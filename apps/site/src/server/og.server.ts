import { inflateSync } from "node:zlib";
import interLatinExt400 from "@fontsource/inter/files/inter-latin-ext-400-normal.woff?inline";
import interLatin400 from "@fontsource/inter/files/inter-latin-400-normal.woff?inline";
import interLatin500 from "@fontsource/inter/files/inter-latin-500-normal.woff?inline";
import interLatin600 from "@fontsource/inter/files/inter-latin-600-normal.woff?inline";
import interViet400 from "@fontsource/inter/files/inter-vietnamese-400-normal.woff?inline";
import newsreaderLatinExt500 from "@fontsource/newsreader/files/newsreader-latin-ext-500-normal.woff?inline";
import newsreaderLatin500 from "@fontsource/newsreader/files/newsreader-latin-500-normal.woff?inline";
import newsreaderViet500 from "@fontsource/newsreader/files/newsreader-vietnamese-500-normal.woff?inline";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import { cacheHeaders, keepPost } from "../lib/keep";
import { SITE } from "../lib/share";
import { fixableUntil, TOUCHED } from "./publish.server";
import { db } from "./rows.server";

// Per-article social card (1200x630 PNG) for /og/p/<id>/<slug>.png, matching
// brand/card.html: white card with the warm amber corner glow, the Human Tokens
// mark at the top, the article's title in Newsreader (wrapped to at most three
// lines, with "..." when too long), the author's name under it, and
// human-tokens.dev at the bottom. Kept by Cloudflare under the post's own tag
// (keepPost), so fixes update within 30s and deletions clear it.

const WIDTH = 1200;
const HEIGHT = 630;
const PAD_X = 96;
const CONTENT_WIDTH = WIDTH - PAD_X * 2; // 1008px
const POST_ID = /^[0-9A-Za-z]{6,16}$/;

let ready: Promise<void> | null = null;
let cachedFontBuffers: Uint8Array[] | null = null;

function decodeDataUrl(url: string): Uint8Array {
	const comma = url.indexOf(",");
	const base64 = comma >= 0 ? url.slice(comma + 1) : url;
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/** Decode a WOFF 1.0 font into an uncompressed SFNT/TTF buffer for resvg's fontdb. */
function woffToTtf(woff: Uint8Array): Uint8Array {
	const v = new DataView(woff.buffer, woff.byteOffset, woff.byteLength);
	if (v.getUint32(0) !== 0x774f4646) return woff;
	const flavor = v.getUint32(4);
	const numTables = v.getUint16(12);
	const totalSfntSize = v.getUint32(16);
	const out = new Uint8Array(totalSfntSize);
	const ov = new DataView(out.buffer);
	ov.setUint32(0, flavor);
	ov.setUint16(4, numTables);
	let searchRange = 1;
	let entrySelector = 0;
	while (searchRange * 2 <= numTables) {
		searchRange *= 2;
		entrySelector++;
	}
	ov.setUint16(6, searchRange * 16);
	ov.setUint16(8, entrySelector);
	ov.setUint16(10, numTables * 16 - searchRange * 16);
	let offset = 12 + numTables * 16;
	for (let i = 0; i < numTables; i++) {
		const dir = 44 + i * 20;
		const tag = v.getUint32(dir);
		const woffOff = v.getUint32(dir + 4);
		const compLen = v.getUint32(dir + 8);
		const origLen = v.getUint32(dir + 12);
		const checksum = v.getUint32(dir + 16);
		const slice = woff.subarray(woffOff, woffOff + compLen);
		const data = compLen < origLen ? inflateSync(slice) : slice;
		out.set(data, offset);
		const odir = 12 + i * 16;
		ov.setUint32(odir, tag);
		ov.setUint32(odir + 4, checksum);
		ov.setUint32(odir + 8, offset);
		ov.setUint32(odir + 12, origLen);
		offset += (origLen + 3) & ~3;
	}
	return out;
}

function fontBuffers(): Uint8Array[] {
	if (!cachedFontBuffers) {
		cachedFontBuffers = [
			newsreaderLatin500,
			newsreaderLatinExt500,
			newsreaderViet500,
			interLatin400,
			interLatinExt400,
			interViet400,
			interLatin500,
			interLatin600,
		].map((dataUrl) => woffToTtf(decodeDataUrl(dataUrl)));
	}
	return cachedFontBuffers;
}

function ensureReady(): Promise<void> {
	if (!ready) {
		ready = initWasm(resvgWasm).catch((error) => {
			ready = null;
			throw error;
		});
	}
	return ready;
}

/** Rough proportional glyph width in ems for Newsreader/Inter (slightly conservative to prevent edge clipping). */
function charEm(ch: string): number {
	if (ch === " ") return 0.26;
	if ("iljtfI1.,;:'\"!|()[]/\\`".includes(ch)) return 0.31;
	if ("r-–".includes(ch)) return 0.39;
	if ("mwMW@—".includes(ch)) return 0.85;
	if (ch >= "A" && ch <= "Z") return 0.68;
	if (ch.codePointAt(0)! > 0x2e7f) return 1.0; // CJK / wide symbols
	return 0.51;
}

function measure(text: string, fontSize: number): number {
	let ems = 0;
	for (const ch of text) ems += charEm(ch);
	return ems * fontSize;
}

/** Fit a single line within `maxWidth`, appending "..." if it doesn't fit. */
function truncateLine(text: string, fontSize: number, maxWidth: number): string {
	const ellipsis = "...";
	const limit = maxWidth - measure(ellipsis, fontSize);
	const words = text.split(" ");
	if (words.length > 1) {
		let built = "";
		for (const word of words) {
			const next = built ? `${built} ${word}` : word;
			if (measure(next, fontSize) <= limit) built = next;
			else break;
		}
		if (built) return `${built.replace(/[,;:.!?\-–—]+$/, "").trimEnd()}${ellipsis}`;
	}
	let built = "";
	for (const ch of text) {
		if (measure(built + ch, fontSize) > limit) break;
		built += ch;
	}
	return `${built.trimEnd()}${ellipsis}`;
}

/** Wrap `text` into at most `maxLines` lines fitting `maxWidth`, ending with "..." if truncated. */
function wrapText(text: string, fontSize: number, maxWidth: number, maxLines: number): { lines: string[]; truncated: boolean } {
	const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
	if (words.length === 0) return { lines: [""], truncated: false };
	const lines: string[] = [];
	let current = "";

	for (let i = 0; i < words.length; i++) {
		const word = words[i];
		const candidate = current ? `${current} ${word}` : word;
		if (measure(candidate, fontSize) <= maxWidth) {
			current = candidate;
			continue;
		}
		if (!current) {
			// Single word wider than the whole line.
			if (lines.length === maxLines - 1) {
				lines.push(truncateLine(word, fontSize, maxWidth));
				return { lines, truncated: true };
			}
			let part = "";
			for (const ch of word) {
				if (measure(part + ch, fontSize) > maxWidth && part) break;
				part += ch;
			}
			lines.push(part);
			words[i] = word.slice(part.length);
			i--;
			continue;
		}
		if (lines.length === maxLines - 1) {
			const rest = `${current} ${words.slice(i).join(" ")}`;
			lines.push(truncateLine(rest, fontSize, maxWidth));
			return { lines, truncated: true };
		}
		lines.push(current);
		current = "";
		i--;
	}
	if (current) lines.push(current);
	return { lines, truncated: false };
}

/** Pick the largest clean title size (80 / 68 / 56 px) that fits without truncation; cap at 3 lines with "...". */
function layoutTitle(title: string): { lines: string[]; fontSize: number; lineHeight: number } {
	const maxWidth = CONTENT_WIDTH - 12;
	const oneLine = wrapText(title, 80, maxWidth, 1);
	if (!oneLine.truncated) return { lines: oneLine.lines, fontSize: 80, lineHeight: 86 };
	const twoLines = wrapText(title, 68, maxWidth, 2);
	if (!twoLines.truncated) return { lines: twoLines.lines, fontSize: 68, lineHeight: 75 };
	const threeLines = wrapText(title, 56, maxWidth, 3);
	return { lines: threeLines.lines, fontSize: 56, lineHeight: 64 };
}

const escapeXml = (s: string) =>
	s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function cardSvg(title: string, author: string): string {
	const { lines, fontSize, lineHeight } = layoutTitle(title);
	const cleanAuthor = author.replace(/\s+/g, " ").trim();
	const shownAuthor = measure(cleanAuthor, 34) > CONTENT_WIDTH ? truncateLine(cleanAuthor, 34, CONTENT_WIDTH) : cleanAuthor;

	// Vertically center the title + author block between the brand header (bottom ~128) and footer (top ~528).
	const authorGap = 24;
	const authorHeight = 36;
	const titleHeight = (lines.length - 1) * lineHeight + fontSize * 0.85;
	const blockHeight = titleHeight + authorGap + authorHeight;
	const topEdge = 136;
	const bottomEdge = 516;
	const blockTop = Math.round(topEdge + (bottomEdge - topEdge - blockHeight) / 2);
	const firstBaseline = Math.round(blockTop + fontSize * 0.8);
	const authorBaseline = Math.round(firstBaseline + (lines.length - 1) * lineHeight + authorGap + 30);
	const titleLetterSpacing = (-fontSize * 0.02).toFixed(2);

	const titleLines = lines
		.map(
			(line, i) =>
				`<text x="${PAD_X}" y="${firstBaseline + i * lineHeight}" font-family="Newsreader" font-weight="500" font-size="${fontSize}" letter-spacing="${titleLetterSpacing}" fill="#1d1d1f">${escapeXml(line)}</text>`,
		)
		.join("\n  ");

	return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
  <defs>
    <radialGradient id="glow" cx="92%" cy="108%" r="75%" fx="92%" fy="108%">
      <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.16"/>
      <stop offset="70%" stop-color="#f59e0b" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="mark" x1="0" x2="1" y1="0" y2="0">
      <stop offset="0%" stop-color="#f59e0b"/>
      <stop offset="100%" stop-color="#ea580c"/>
    </linearGradient>
  </defs>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="#ffffff"/>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#glow)"/>
  <g transform="translate(${PAD_X}, 84) scale(2.3636)" fill="url(#mark)">
    <rect x="0" y="0" width="22" height="4" rx="2"/>
    <rect x="0" y="7" width="16" height="4" rx="2"/>
    <rect x="0" y="14" width="10" height="4" rx="2"/>
  </g>
  <text x="${PAD_X + 72}" y="118" font-family="Inter SemiBold, Inter" font-weight="600" font-size="34" letter-spacing="-0.34" fill="#1d1d1f">${escapeXml(SITE.name)}</text>
  ${titleLines}
  <text x="${PAD_X}" y="${authorBaseline}" font-family="Inter" font-weight="400" font-size="34" letter-spacing="-0.17" fill="#6e6e73">${escapeXml(shownAuthor)}</text>
  <text x="${PAD_X}" y="554" font-family="Inter Medium, Inter" font-weight="500" font-size="26" fill="#c2410c">human-tokens.dev</text>
</svg>`;
}

/** Render a post's 1200x630 social card as PNG bytes. */
export async function renderPostCard(title: string, author: string): Promise<Uint8Array> {
	await ensureReady();
	const svg = cardSvg(title, author);
	return new Resvg(svg, {
		fitTo: { mode: "width", value: WIDTH },
		font: { fontBuffers: fontBuffers() },
	})
		.render()
		.asPng();
}

/** GET /og/p/<id>/<slug>.png: a post's social card, cached like the post itself. */
export async function postCardResponse(id: string, slug: string): Promise<Response> {
	if (!POST_ID.test(id)) return new Response("Not found", { status: 404 });
	const row = await db()
		.prepare(
			`SELECT p.id, p.slug, p.title, p.published_at, a.name AS author, ${TOUCHED} AS touched
			 FROM posts p JOIN authors a ON a.id = p.author_id WHERE p.id = ?`,
		)
		.bind(id)
		.first<{ id: string; slug: string; title: string; published_at: string; author: string; touched: number }>();
	if (!row) return new Response("Not found", { status: 404 });

	const fixable = fixableUntil(row) !== null;
	const headers = cacheHeaders(keepPost(row.id, fixable));
	if (row.slug !== slug) {
		return new Response(null, {
			status: fixable ? 302 : 301,
			headers: { ...headers, Location: `/og/p/${row.id}/${row.slug}.png` },
		});
	}

	const png = await renderPostCard(row.title, row.author);
	return new Response(png as unknown as BodyInit, {
		status: 200,
		headers: {
			...headers,
			"Content-Type": "image/png",
		},
	});
}
