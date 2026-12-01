import interLatinExt400 from "@fontsource/inter/files/inter-latin-ext-400-normal.woff?inline";
import interLatin400 from "@fontsource/inter/files/inter-latin-400-normal.woff?inline";
import interLatin500 from "@fontsource/inter/files/inter-latin-500-normal.woff?inline";
import interLatin600 from "@fontsource/inter/files/inter-latin-600-normal.woff?inline";
import interViet400 from "@fontsource/inter/files/inter-vietnamese-400-normal.woff?inline";
import newsreaderLatinExt500 from "@fontsource/newsreader/files/newsreader-latin-ext-500-normal.woff?inline";
import newsreaderLatin500 from "@fontsource/newsreader/files/newsreader-latin-500-normal.woff?inline";
import newsreaderViet500 from "@fontsource/newsreader/files/newsreader-vietnamese-500-normal.woff?inline";
import { initWasm as initResvg, Resvg } from "@resvg/resvg-wasm";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import type { ReactNode } from "react";
import satori, { type Font, init as initSatori } from "satori/standalone";
import layoutWasm from "satori/layout.wasm";
import { cacheHeaders, keepPost } from "../lib/keep";
import { SITE } from "../lib/share";
import { fixableUntil, TOUCHED } from "./publish.server";
import { db } from "./rows.server";

// Per-article social card (1200x630 PNG) for /og/p/<id>/<slug>.png, matching
// brand/card.html: white card with the warm amber corner glow, the Human Tokens
// mark at the top, the article's title in Newsreader, the author's name under
// it, and human-tokens.dev at the bottom. Kept by Cloudflare under the post's
// own tag (keepPost), so fixes update within 30s and deletions clear it.

const WIDTH = 1200;
const HEIGHT = 630;
const POST_ID = /^[0-9A-Za-z]{6,16}$/;

let ready: Promise<void> | null = null;
let cachedFonts: Font[] | null = null;

function decodeDataUrl(url: string): ArrayBuffer {
	const comma = url.indexOf(",");
	const base64 = comma >= 0 ? url.slice(comma + 1) : url;
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes.buffer;
}

function fonts(): Font[] {
	if (!cachedFonts) {
		cachedFonts = [
			{ name: "Newsreader", data: decodeDataUrl(newsreaderLatin500), weight: 500, style: "normal" },
			{ name: "NewsreaderExt", data: decodeDataUrl(newsreaderLatinExt500), weight: 500, style: "normal" },
			{ name: "NewsreaderViet", data: decodeDataUrl(newsreaderViet500), weight: 500, style: "normal" },
			{ name: "Inter", data: decodeDataUrl(interLatin400), weight: 400, style: "normal" },
			{ name: "InterExt", data: decodeDataUrl(interLatinExt400), weight: 400, style: "normal" },
			{ name: "InterViet", data: decodeDataUrl(interViet400), weight: 400, style: "normal" },
			{ name: "Inter", data: decodeDataUrl(interLatin500), weight: 500, style: "normal" },
			{ name: "Inter", data: decodeDataUrl(interLatin600), weight: 600, style: "normal" },
		];
	}
	return cachedFonts;
}

function ensureReady(): Promise<void> {
	if (!ready) {
		ready = Promise.all([initSatori(layoutWasm), initResvg(resvgWasm)])
			.then(() => {})
			.catch((error) => {
				ready = null;
				throw error;
			});
	}
	return ready;
}

/** Step title size down for longer titles so short ones feel stately and long ones still fit cleanly. */
function titleStyle(length: number): { fontSize: number; lineHeight: number; maxChars: number } {
	if (length <= 34) return { fontSize: 84, lineHeight: 1.05, maxChars: 110 };
	if (length <= 72) return { fontSize: 68, lineHeight: 1.08, maxChars: 110 };
	return { fontSize: 56, lineHeight: 1.12, maxChars: 105 };
}

/** Trim overly long text at a word boundary with "..." so the card never crowds or overflows. */
function clip(text: string, max: number): string {
	const clean = text.replace(/\s+/g, " ").trim();
	if (clean.length <= max) return clean;
	const cut = clean.slice(0, max - 3);
	const space = cut.lastIndexOf(" ");
	const trimmed = (space > max * 0.5 ? cut.slice(0, space) : cut).replace(/[,;:.!?\-–—]+$/, "").trimEnd();
	return `${trimmed}...`;
}

/** Build the card's virtual element tree (same palette and typography as brand/card.html). */
function cardTree(title: string, author: string): ReactNode {
	const cleanTitle = title.replace(/\s+/g, " ").trim();
	const { fontSize, lineHeight, maxChars } = titleStyle(cleanTitle.length);
	const shownTitle = clip(cleanTitle, maxChars);
	const shownAuthor = clip(author, 60);

	return {
		type: "div",
		props: {
			style: {
				position: "relative",
				display: "flex",
				flexDirection: "column",
				justifyContent: "space-between",
				boxSizing: "border-box",
				width: "100%",
				height: "100%",
				padding: "84px 96px 76px",
				backgroundColor: "#ffffff",
				color: "#1d1d1f",
				fontFamily: "Inter, InterExt, InterViet",
				overflow: "hidden",
			},
			children: [
				// Warm amber glow at bottom-right, matching brand/card.html's radial-gradient.
				{
					type: "svg",
					props: {
						viewBox: `0 0 ${WIDTH} ${HEIGHT}`,
						width: WIDTH,
						height: HEIGHT,
						style: { position: "absolute", top: 0, left: 0 },
						children: [
							{
								type: "defs",
								props: {
									children: {
										type: "radialGradient",
										props: {
											id: "glow",
											cx: "92%",
											cy: "108%",
											r: "75%",
											fx: "92%",
											fy: "108%",
											children: [
												{ type: "stop", props: { offset: "0%", stopColor: "#f59e0b", stopOpacity: 0.16 } },
												{ type: "stop", props: { offset: "70%", stopColor: "#f59e0b", stopOpacity: 0 } },
											],
										},
									},
								},
							},
							{ type: "rect", props: { x: 0, y: 0, width: WIDTH, height: HEIGHT, fill: "url(#glow)" } },
						],
					},
				},
				// Brand header: three-bar mark + "Human Tokens".
				{
					type: "div",
					props: {
						style: {
							display: "flex",
							alignItems: "center",
							gap: 20,
							fontSize: 34,
							fontWeight: 600,
							letterSpacing: "-0.01em",
						},
						children: [
							{
								type: "svg",
								props: {
									viewBox: "0 0 22 18",
									width: 52,
									height: 43,
									children: [
										{
											type: "defs",
											props: {
												children: {
													type: "linearGradient",
													props: {
														id: "mark",
														x1: "0",
														x2: "1",
														y1: "0",
														y2: "0",
														children: [
															{ type: "stop", props: { offset: "0%", stopColor: "#f59e0b" } },
															{ type: "stop", props: { offset: "100%", stopColor: "#ea580c" } },
														],
													},
												},
											},
										},
										{
											type: "g",
											props: {
												fill: "url(#mark)",
												children: [
													{ type: "rect", props: { x: 0, y: 0, width: 22, height: 4, rx: 2 } },
													{ type: "rect", props: { x: 0, y: 7, width: 16, height: 4, rx: 2 } },
													{ type: "rect", props: { x: 0, y: 14, width: 10, height: 4, rx: 2 } },
												],
											},
										},
									],
								},
							},
							SITE.name,
						],
					},
				},
				// Article title + author name.
				{
					type: "div",
					props: {
						style: {
							display: "flex",
							flexDirection: "column",
						},
						children: [
							{
								type: "div",
								props: {
									style: {
										display: "block",
										fontFamily: "Newsreader, NewsreaderExt, NewsreaderViet",
										fontWeight: 500,
										fontSize,
										lineHeight,
										letterSpacing: "-0.02em",
										color: "#1d1d1f",
										maxHeight: Math.ceil(fontSize * lineHeight * 3) + 6,
										overflow: "hidden",
										textOverflow: "ellipsis",
										lineClamp: 3,
									},
									children: shownTitle,
								},
							},
							{
								type: "div",
								props: {
									style: {
										marginTop: 22,
										fontFamily: "Inter, InterExt, InterViet",
										fontWeight: 400,
										fontSize: 34,
										lineHeight: 1.3,
										letterSpacing: "-0.005em",
										color: "#6e6e73",
									},
									children: shownAuthor,
								},
							},
						],
					},
				},
				// Domain footer.
				{
					type: "div",
					props: {
						style: {
							display: "flex",
							color: "#c2410c",
							fontSize: 26,
							fontWeight: 500,
						},
						children: "human-tokens.dev",
					},
				},
			],
		},
	} as unknown as ReactNode;
}

/** Render a post's 1200x630 social card as PNG bytes. */
export async function renderPostCard(title: string, author: string): Promise<Uint8Array> {
	await ensureReady();
	const svg = await satori(cardTree(title, author), { width: WIDTH, height: HEIGHT, fonts: fonts() });
	const png = new Resvg(svg, { fitTo: { mode: "width", value: WIDTH } }).render().asPng();
	return png;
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
