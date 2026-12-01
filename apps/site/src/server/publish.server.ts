import { auth } from "./auth.server";
import { imageSources } from "@human-tokens/renderer";
import { deriveFromMarkdown } from "./derive";
import { renderMarkdown } from "./render";
import { checkPictures, outsidePictures, pictureStatements, picturesIn, picturesOf, sweepPictures } from "./images.server";
import { forget, pagesShowing, TAGS } from "./cache.server";
import { db } from "./rows.server";

// Publishing from Fold MD: who is asking (by the token Fold MD got when you
// connected it), becoming an author on your first publish, and publishing,
// fixing (only in the fix window), responding to a piece, adding a P.S. and
// unpublishing your own pieces. The HTTP side is routes/api.fold.$.ts.

/** A refusal Fold MD can show as it is. */
export class PublishError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

type Author = { id: string; handle: string; name: string };
export type Publisher = { id: string; name: string; image: string | null; author: Author | null };

/**
 * Who is publishing: Fold MD, from `Authorization: Bearer <token>`, or the
 * site's own writer (/write/web), from your sign-in cookie. A cookie counts only
 * when the request comes from one of the site's own pages: browsers always
 * send the page's Origin with a POST, PUT or DELETE, and another website
 * can't fake it, so no other page can publish in your name (fromThisSite).
 */
export async function publisherFrom(request: Request): Promise<Publisher> {
	const authorization = request.headers.get("authorization");
	let session: Awaited<ReturnType<typeof auth.api.getSession>>;
	if (authorization?.toLowerCase().startsWith("bearer ")) {
		session = await auth.api.getSession({ headers: new Headers({ authorization }) });
		if (!session) throw new PublishError(401, "This connection has ended. Connect Fold MD again.");
	} else if (fromThisSite(request)) {
		session = await auth.api.getSession({ headers: new Headers({ cookie: request.headers.get("cookie") ?? "" }) });
		if (!session) throw new PublishError(401, "Sign in to publish.");
	} else {
		throw new PublishError(401, "Connect Fold MD to your account first.");
	}
	const author = await db()
		.prepare("SELECT id, handle, name FROM authors WHERE user_id = ?")
		.bind(session.user.id)
		.first<Author>();
	return { id: session.user.id, name: author?.name ?? session.user.name, image: session.user.image ?? null, author };
}

/**
 * Sent by one of the site's own pages (see publisherFrom). A change (POST,
 * PUT, DELETE) must carry the site's Origin. A read (GET: looking up a post
 * whose link you pasted) carries no Origin from the site's own pages, so it
 * counts unless the browser says it came from elsewhere: another website's
 * scripts can't read the answer, and the sign-in cookie (SameSite=Lax) isn't
 * sent with their requests anyway.
 */
function fromThisSite(request: Request) {
	const origin = request.headers.get("origin");
	const site = request.headers.get("sec-fetch-site");
	const here = new URL(request.url).origin;
	if (request.method === "GET") return (origin === null || origin === here) && (site === null || site === "same-origin");
	return origin !== null && origin === here && site !== "cross-site";
}

function requireAuthor(publisher: Publisher): Author {
	if (!publisher.author) throw new PublishError(409, "Choose your author name before your first publish.");
	return publisher.author;
}

// ----------------------------------------------------------------- authors

const RESERVED = new Set([
	"admin", "api", "archive", "auth", "connect", "fold", "fold-md", "help", "human-tokens",
	"humantokens", "p", "rules", "settings", "support", "write",
]);

/** Your public name and handle, once, on your first publish. */
export async function becomeAuthor(publisher: Publisher, input: Record<string, unknown>): Promise<Author> {
	if (publisher.author) return publisher.author;
	if (typeof input.name !== "string" || typeof input.handle !== "string") throw new PublishError(400, "A name and a handle, please.");
	const name = input.name.trim().replace(/\s+/g, " ");
	const handle = input.handle.trim().replace(/^@/, "").toLowerCase();
	if (name.length < 1 || name.length > 60) throw new PublishError(400, "Your name should be 1 to 60 characters.");
	if (!/^[a-z0-9](?:[a-z0-9_-]{0,28}[a-z0-9])?$/.test(handle) || handle.length < 2) {
		throw new PublishError(400, "A handle is 2 to 30 letters, numbers, - or _, starting and ending with a letter or number.");
	}
	if (RESERVED.has(handle)) throw new PublishError(409, `@${handle} isn't available.`);

	const author = { id: `a_${randomId(10)}`, handle, name };
	try {
		await db()
			.prepare("INSERT INTO authors (id, handle, name, user_id) VALUES (?, ?, ?, ?)")
			.bind(author.id, author.handle, author.name, publisher.id)
			.run();
	} catch (error) {
		if (!/UNIQUE/i.test(String(error))) throw error;
		// Either the handle is taken, or this person became an author a moment ago.
		const mine = await db().prepare("SELECT id, handle, name FROM authors WHERE user_id = ?").bind(publisher.id).first<Author>();
		if (mine) return mine;
		throw new PublishError(409, `@${handle} is taken. Try another.`);
	}
	return author;
}

// ------------------------------------------------------------------- posts

const MAX_MARKDOWN = 200_000;

const slugify = (title: string) =>
	title
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 60) || "untitled";

const minutes = (words: number) => Math.max(1, Math.round(words / 220));

function markdownFrom(value: unknown) {
	if (typeof value !== "string" || !value.trim()) throw new PublishError(400, "There's nothing to publish yet.");
	if (value.length > MAX_MARKDOWN) throw new PublishError(413, "This post is too long to publish.");
	return value;
}

/**
 * What the feed will show of a piece: its title and opening lines. And,
 * when you've published as many new pieces as you can for now, why
 * (`limitReached`), so Fold MD can say so before you publish.
 */
export async function preview(publisher: Publisher, input: Record<string, unknown>, origin: string) {
	const markdown = markdownFrom(input.markdown);
	const derived = deriveFromMarkdown(markdown);
	return {
		title: derived.title,
		opening: JSON.parse(derived.opening) as string[],
		words: derived.wordCount,
		minutes: minutes(derived.wordCount),
		limitReached: publisher.author ? await limitReached(publisher.author) : null,
		duplicate: publisher.author ? await alreadyPublished(publisher.author, derived, origin) : null,
	};
}

/**
 * One of your posts that this looks like (the same title, or the same
 * opening), so publishing it again as a new post is a choice, not an
 * accident. The site is what knows: Fold MD forgets a post once its fix
 * window closes.
 */
async function alreadyPublished(author: Author, derived: { title: string | null; opening: string }, origin: string) {
	const row = await db()
		.prepare(
			`SELECT id, slug, title, published_at FROM posts
			 WHERE author_id = ?1 AND (lower(title) = lower(?2) OR (opening = ?3 AND ?3 <> '[]'))
			 ORDER BY published_at DESC LIMIT 1`,
		)
		.bind(author.id, derived.title ?? "", derived.opening)
		.first<{ id: string; slug: string; title: string; published_at: string }>();
	return row && { id: row.id, title: row.title, url: `${origin}/p/${row.id}/${row.slug}`, publishedAt: row.published_at };
}

/**
 * New pieces an author can publish in 30 days. Writing every day fits
 * easily; a script publishing thousands doesn't. Fixes and P.S.es don't
 * count, and a deleted piece still does (migrations/0011_publish_limit.sql).
 */
export const PUBLISH_LIMIT = 50;
const LIMIT_DAYS = 30;

/** Why you can't publish a new piece just now, or null when you can. */
async function limitReached(author: Author): Promise<string | null> {
	const since = new Date(Date.now() - LIMIT_DAYS * 86_400_000).toISOString();
	const { results } = await db()
		.prepare("SELECT created_at FROM publishes WHERE author_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT ?")
		.bind(author.id, since, PUBLISH_LIMIT)
		.all<{ created_at: string }>();
	if (results.length < PUBLISH_LIMIT) return null;
	// A place frees up 30 days after the oldest of those went up.
	const free = new Date(Date.parse(results[results.length - 1].created_at) + LIMIT_DAYS * 86_400_000);
	const day = free.toLocaleDateString("en", { month: "long", day: "numeric", timeZone: "UTC" });
	return `You've published ${PUBLISH_LIMIT} new posts in the last ${LIMIT_DAYS} days, the most for now. You can publish a new one again on ${day}. You can still fix a post, or add a P.S.`;
}

/**
 * A published piece's text can still be fixed for this long after it went
 * up, and only until someone else reacts or comments. After that it's locked:
 * what readers reacted to stays what's there.
 */
export const FIX_WINDOW_MINUTES = 15;
const FIX_WINDOW_MS = FIX_WINDOW_MINUTES * 60_000;

export const LOCKED =
	"Its text is locked now: it's been up for more than 15 minutes, or someone else has reacted or commented. Your changes stay on your Mac.";

export type Published = {
	id: string;
	slug: string;
	url: string;
	title: string;
	publishedAt: string;
	updatedAt: string;
	/** Until when its text can still be fixed; null once it's locked. */
	fixableUntil: string | null;
};

type PostRow = {
	id: string;
	slug: string;
	title: string;
	published_at: string;
	updated_at: string;
	/** 1 once anyone but its author has reacted or commented. */
	touched: number;
};

export function fixableUntil(row: Pick<PostRow, "published_at" | "touched">, now = Date.now()): string | null {
	if (row.touched) return null;
	const until = Date.parse(row.published_at) + FIX_WINDOW_MS;
	return until > now ? new Date(until).toISOString() : null;
}

const toPublished = (row: PostRow, origin: string): Published => ({
	id: row.id,
	slug: row.slug,
	url: `${origin}/p/${row.id}/${row.slug}`,
	title: row.title,
	publishedAt: row.published_at,
	updatedAt: row.updated_at,
	fixableUntil: fixableUntil(row),
});

/**
 * Publish a file, or fix the post it was published as, while that's still
 * allowed (see FIX_WINDOW_MINUTES); after that, 423 Locked. `sourceId` is
 * Fold MD's id for the file. `respondsTo`, on a new piece, is the id of the
 * piece it responds to: one of yours (a follow-up) or anyone's (a reply).
 * Every publish asks for the pledge.
 */
export async function publish(
	publisher: Publisher,
	input: Record<string, unknown>,
	origin: string,
): Promise<Published & { created: boolean }> {
	const author = requireAuthor(publisher);
	if (input.pledge !== true) throw new PublishError(400, "Publishing needs your promise that you wrote this yourself.");
	if (typeof input.sourceId !== "string" || !/^[0-9A-Za-z-]{8,64}$/.test(input.sourceId)) throw new PublishError(400, "Missing the file's id.");
	const markdown = markdownFrom(input.markdown);
	const derived = deriveFromMarkdown(markdown);
	if (!derived.title) throw new PublishError(400, "Give the post a title: a first line like “# My title”.");
	// Its pictures were uploaded first (images.server.ts); they're all here, within the limits.
	// A picture from another website could change after the post is locked,
	// and would see every reader: Fold MD sends those along too.
	if (outsidePictures(markdown)) {
		throw new PublishError(400, "Every picture goes up with the post. Update Fold MD, then publish again.");
	}
	const pictures = picturesIn(markdown);
	await checkPictures(pictures);
	const now = new Date().toISOString();

	// A whole series, joined into one piece by Fold MD: how many chapters.
	let parts: number | null = null;
	if (input.parts !== undefined && input.parts !== null) {
		if (typeof input.parts !== "number" || !Number.isInteger(input.parts) || input.parts < 1 || input.parts > 200) {
			throw new PublishError(400, "A series has 1 to 200 parts.");
		}
		parts = input.parts;
	}

	// (`follows` is what Fold MD sent before replies.)
	const target = input.respondsTo ?? input.follows;
	let respondsTo: string | null = null;
	if (target !== undefined && target !== null) {
		if (typeof target !== "string" || !(await anyPost(postId(target)))) {
			throw new PublishError(404, "That post isn't on the site, so this can't respond to it.");
		}
		respondsTo = target;
	}

	const existing = await db()
		.prepare(`SELECT id, published_at, ${TOUCHED} AS touched FROM posts p WHERE author_id = ? AND source_id = ?`)
		.bind(author.id, input.sourceId)
		.first<Pick<PostRow, "id" | "published_at" | "touched">>();
	if (existing && respondsTo) throw new PublishError(409, "A response is a new post: it needs a new file id.");
	if (existing && !fixableUntil(existing)) throw new PublishError(423, LOCKED);
	if (!existing) {
		const reached = await limitReached(author);
		if (reached) throw new PublishError(429, reached);
	}
	const id = existing?.id ?? randomId(8);
	const before = existing ? await picturesOf(id) : [];

	// One batch, one transaction: the post, its pictures and (for a new
	// post) the count towards the monthly limit all save, or none does.
	// The statements after the first run only if it wrote the post: its
	// updated_at is then this publish's own time.
	const written = { sql: "EXISTS (SELECT 1 FROM posts WHERE id = ? AND updated_at = ?)", values: [id, now] };
	// The fix window is checked again in the write itself, so a reaction
	// that lands in between still locks it.
	const save = db()
		.prepare(
			`INSERT INTO posts (id, author_id, source_id, slug, title, excerpt, markdown, word_count, shape, opening, pledged_at, published_at, updated_at, responds_to, parts, html)
			 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, ?11, ?13, ?14, ?15)
			 ON CONFLICT (id) DO UPDATE SET slug = ?4, title = ?5, excerpt = ?6, markdown = ?7, word_count = ?8,
			   shape = ?9, opening = ?10, pledged_at = ?11, updated_at = ?11, parts = ?14, html = ?15
			 WHERE posts.author_id = ?2 AND posts.published_at > ?12
			   AND NOT EXISTS (SELECT 1 FROM reactions WHERE post_id = posts.id
			     AND user_id IS NOT (SELECT user_id FROM authors WHERE id = posts.author_id))
			   AND NOT EXISTS (SELECT 1 FROM comments WHERE post_id = posts.id
			     AND user_id IS NOT (SELECT user_id FROM authors WHERE id = posts.author_id))`,
		)
		.bind(
			id,
			author.id,
			input.sourceId,
			slugify(derived.title),
			derived.title,
			derived.excerpt,
			markdown,
			derived.wordCount,
			derived.shape,
			derived.opening,
			now,
			new Date(Date.parse(now) - FIX_WINDOW_MS).toISOString(),
			respondsTo,
			parts,
			// Rendered once here, not on every visit (render.ts).
			renderMarkdown(markdown),
		);
	let results: D1Result[];
	try {
		results = await db().batch([
			save,
			...pictureStatements(id, pictures, written),
			...(existing
				? []
				: [db().prepare(`INSERT INTO publishes (author_id, created_at) SELECT ?, ? WHERE ${written.sql}`).bind(author.id, now, ...written.values)]),
		]);
	} catch (error) {
		// The same new post sent twice at once (a retry while the first was
		// still saving): the first one saved it, so answer with that.
		if (!existing && String(error).includes("posts.source_id")) {
			const first = await db()
				.prepare(`SELECT id, slug, title, published_at, updated_at, ${TOUCHED} AS touched FROM posts p WHERE author_id = ? AND source_id = ?`)
				.bind(author.id, input.sourceId)
				.first<PostRow>();
			if (first) return { ...toPublished(first, origin), created: false };
		}
		throw error;
	}
	if (!results[0].meta.changes) throw new PublishError(existing ? 423 : 500, existing ? LOCKED : "The post didn't save. Try again.");

	await sweepPictures(before.filter((h) => !pictures.includes(h)));
	const row = await ownPost(author, id);
	if (!row) throw new PublishError(500, "The post didn't save. Try again.");
	// Other stored pages show its title: the post it responds to (which lists
	// it) and, after a fix, the posts already responding to it. (Its own page
	// is stored only 30 seconds while it can be fixed: no clearing needed.)
	await forget(existing ? await pagesShowing(id) : respondsTo ? [TAGS.post(respondsTo)] : []);
	// A new post: the lists show it once its fix window ends, so they're
	// cleared then (a fix doesn't move that time).
	if (!existing) await forget([TAGS.home, TAGS.archive, TAGS.author(author.handle)], new Date(Date.parse(now) + FIX_WINDOW_MS).toISOString());
	return { ...toPublished(row, origin), created: !existing };
}

/** 1 once anyone has reacted to or commented on post `p`. */
/**
 * Someone other than its author has reacted or commented: the text is
 * locked, so it stays what they responded to. The author's own don't count.
 */
const NOT_THE_AUTHOR = "user_id IS NOT (SELECT user_id FROM authors WHERE id = p.author_id)";
export const TOUCHED = `(EXISTS (SELECT 1 FROM reactions WHERE post_id = p.id AND ${NOT_THE_AUTHOR})
	OR EXISTS (SELECT 1 FROM comments WHERE post_id = p.id AND ${NOT_THE_AUTHOR}))`;

/** Any piece on the site, by anyone: what a response points at. */
async function anyPost(id: string) {
	return db()
		.prepare("SELECT p.id, p.slug, p.title, p.author_id, a.name, a.handle FROM posts p JOIN authors a ON a.id = p.author_id WHERE p.id = ?")
		.bind(id)
		.first<{ id: string; slug: string; title: string; author_id: string; name: string; handle: string }>();
}

/**
 * A piece Fold MD was given the link of, to respond to: its title, who
 * wrote it, and whether that's you (a follow-up) or not (a reply).
 */
export async function piece(publisher: Publisher, id: string, origin: string) {
	const row = await anyPost(postId(id));
	if (!row) throw new PublishError(404, "That post isn't on the site.");
	return {
		id: row.id,
		title: row.title,
		url: `${origin}/p/${row.id}/${row.slug}`,
		author: { name: row.name, handle: row.handle },
		yours: row.author_id === publisher.author?.id,
	};
}

async function ownPost(author: Author, id: string) {
	return db()
		.prepare(`SELECT id, slug, title, published_at, updated_at, ${TOUCHED} AS touched FROM posts p WHERE id = ? AND author_id = ?`)
		.bind(id, author.id)
		.first<PostRow>();
}

const postId = (value: string) => {
	if (!/^[0-9A-Za-z]{6,16}$/.test(value)) throw new PublishError(404, "No such post.");
	return value;
};

/** One of your posts as it stands on the site, with its P.S.es, or 404 if it's gone. */
export async function published(
	publisher: Publisher,
	id: string,
	origin: string,
): Promise<Published & { postscripts: Postscript[] }> {
	const row = await ownPost(requireAuthor(publisher), postId(id));
	if (!row) throw new PublishError(404, "This post isn't on the site.");
	const { results } = await db()
		.prepare("SELECT id, body, created_at FROM postscripts WHERE post_id = ? ORDER BY created_at")
		.bind(row.id)
		.all<{ id: string; body: string; created_at: string }>();
	return { ...toPublished(row, origin), postscripts: results.map((r) => ({ id: r.id, body: r.body, createdAt: r.created_at })) };
}

// --------------------------------------------------------------------- P.S.

/** A P.S. is short: anything longer belongs in a follow-up. */
export const PS_MAX_WORDS = 150;
const PS_MAX_CHARS = 1_500;

export type Postscript = { id: string; body: string; createdAt: string };

const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** Add a P.S. under one of your pieces. It can't be edited or removed. */
export async function addPostscript(publisher: Publisher, id: string, input: Record<string, unknown>): Promise<Postscript> {
	const author = requireAuthor(publisher);
	if (input.pledge !== true) throw new PublishError(400, "A P.S. needs your promise that you wrote it yourself.");
	if (typeof input.body !== "string" || !input.body.trim()) throw new PublishError(400, "Write the P.S. first.");
	const body = input.body
		.replace(/\r\n?/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	if (wordsIn(body) > PS_MAX_WORDS || body.length > PS_MAX_CHARS) {
		throw new PublishError(400, `A P.S. is at most ${PS_MAX_WORDS} words. For more, publish a follow-up.`);
	}
	if (imageSources(body).length > 0) throw new PublishError(400, "A P.S. is words only. For pictures, publish a follow-up.");
	const row = await ownPost(author, postId(id));
	if (!row) throw new PublishError(404, "This post isn't on the site.");
	// Sent twice (Publish clicked again): it's there already.
	const same = await db().prepare("SELECT 1 FROM postscripts WHERE post_id = ? AND body = ?").bind(row.id, body).first();
	if (same) throw new PublishError(409, "This P.S. is already under the post.");

	const postscript = { id: randomId(10), body, createdAt: new Date().toISOString() };
	await db()
		.prepare("INSERT INTO postscripts (id, post_id, body, pledged_at, created_at, html) VALUES (?1, ?2, ?3, ?4, ?4, ?5)")
		.bind(postscript.id, row.id, body, postscript.createdAt, renderMarkdown(body))
		.run();
	await forget([TAGS.post(row.id)]);
	return postscript;
}

/** Take one of your posts down, with its reactions, comments and pictures. */
export async function unpublish(publisher: Publisher, id: string): Promise<void> {
	const author = requireAuthor(publisher);
	const pictures = await picturesOf(postId(id));
	const showing = await pagesShowing(postId(id));
	const { meta } = await db().prepare("DELETE FROM posts WHERE id = ? AND author_id = ?").bind(postId(id), author.id).run();
	if (!meta.changes) throw new PublishError(404, "This post isn't on the site.");
	await forget([...showing, TAGS.home, TAGS.archive, TAGS.author(author.handle)]);
	await sweepPictures(pictures);
}

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const randomId = (length: number) =>
	[...crypto.getRandomValues(new Uint8Array(length))].map((byte) => ALPHABET[byte % 62]).join("");
