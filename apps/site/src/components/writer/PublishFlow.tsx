import { imageSources } from "@human-tokens/renderer";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { answeringLink } from "../../lib/answering";
import { refreshYou, type You } from "../../lib/you";
import { Sheet } from "../Sheet";
import { SignInPrompt } from "../SignIn";
import { type Draft, fixable, type PublishedPost } from "./draft";

// Publishing from the writer: the same steps as Fold MD's publish sheet
// (FoldMD/PublishSheet.swift), through the same API (routes/api.fold.$.ts),
// which takes your sign-in cookie from the site's own pages. Sign in if
// you haven't; on your first post, choose how you'll appear; see how it
// starts in the feed; promise you wrote it yourself; publish. Within 15
// minutes, publishing again fixes it. As in Fold MD, the draft can instead
// go up as a P.S. under one of your posts, and a new post can respond to
// any post: you paste the post's link (Copy link gives you yours).

type Preview = {
	title: string | null;
	opening: string[];
	words: number;
	minutes: number;
	limitReached: string | null;
	duplicate: { id: string; title: string; url: string; publishedAt: string } | null;
};

type Published = { id: string; url: string; title: string; fixableUntil: string | null; created: boolean };

class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

async function api<T>(path: string, method: "GET" | "POST" | "PUT", body?: unknown, signal?: AbortSignal): Promise<T> {
	let response: Response;
	try {
		response = await fetch(`/api/fold/${path}`, {
			method,
			headers: body === undefined ? undefined : { "content-type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
			credentials: "same-origin",
			signal,
		});
	} catch (failure) {
		if (signal?.aborted) throw failure;
		throw new ApiError(0, "Couldn't reach the site. Check your connection and try again.");
	}
	const data = (await response.json().catch(() => ({}))) as { error?: string };
	if (!response.ok) throw new ApiError(response.status, data.error ?? "Something went wrong on the site. Try again.");
	return data as T;
}

/** A handle from a name: "Ada Lovelace" → "adalovelace". */
const suggestedHandle = (name: string) =>
	name
		.normalize("NFKD")
		.toLowerCase()
		.replace(/[^a-z0-9]/g, "")
		.slice(0, 30);

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const day = (iso: string) => new Date(iso).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" });

const LOCKED =
	"Its text is locked now: it's been up for more than 15 minutes, or someone else has reacted or commented. You can publish this version as a new post, or add a P.S. under it.";

/** What the draft goes up as: a post (new, or a fix), or a P.S. under one of your posts. */
type Kind = "post" | "ps";

/** A post whose link was pasted: what it is, and whether it's yours (GET /api/fold/pieces/<id>). */
type Piece = { id: string; title: string; url: string; author: { name: string; handle: string }; yours: boolean };

/** A P.S. is short: anything longer belongs in a follow-up (server/publish.server.ts, PS_MAX_WORDS). */
const PS_MAX_WORDS = 150;
const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** The post id in a pasted link: …/p/<id>/<slug> (as Fold MD reads it). */
const postIdIn = (link: string) => link.trim().match(/\/p\/([0-9A-Za-z]{6,16})(?:[/?#]|$)/)?.[1] ?? null;

/** Look a pasted link up on the site, a moment after typing stops: the post, or what's wrong. */
function usePiece(link: string): { piece: Piece | null; problem: string | null } {
	const [found, setFound] = useState<{ link: string; piece: Piece | null; problem: string | null } | null>(null);
	useEffect(() => {
		const id = postIdIn(link);
		if (!link.trim() || !id) return;
		const controller = new AbortController();
		const timer = setTimeout(() => {
			api<Piece>(`pieces/${id}`, "GET", undefined, controller.signal)
				.then((piece) => setFound({ link, piece, problem: null }))
				.catch((failure) => {
					if (!controller.signal.aborted) setFound({ link, piece: null, problem: (failure as Error).message });
				});
		}, 300);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [link]);
	if (!link.trim()) return { piece: null, problem: null };
	if (!postIdIn(link)) return { piece: null, problem: `Paste the link of a post, like ${location.host}/p/…` };
	return found?.link === link ? found : { piece: null, problem: null };
}

/** A post's link, to paste into a P.S. or a response: "Copied" for a moment. */
function CopyLink({ url, className = "publish-secondary" }: { url: string; className?: string }) {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 1500);
		return () => clearTimeout(timer);
	}, [copied]);
	return (
		<button
			type="button"
			className={className}
			onClick={() => navigator.clipboard.writeText(url).then(() => setCopied(true), () => {})}
		>
			{copied ? "Copied" : "Copy link"}
		</button>
	);
}

/** Where a pasted link is typed, and what was found (or what's wrong). */
function LinkField({
	label,
	link,
	onLink,
	found,
	problem,
	disabled,
}: {
	label: string;
	link: string;
	onLink: (link: string) => void;
	found: string | null;
	problem: string | null;
	disabled: boolean;
}) {
	return (
		<label className="publish-link">
			<span>{label}</span>
			<input
				value={link}
				onChange={(e) => onLink(e.target.value)}
				placeholder="Paste its link"
				inputMode="url"
				autoCapitalize="none"
				autoCorrect="off"
				spellCheck={false}
				disabled={disabled}
			/>
			{found && <small className="publish-found">{found}</small>}
			{problem && <small className="publish-error">{problem}</small>}
		</label>
	);
}

export function PublishFlow({
	open,
	onClose,
	you,
	draft,
	onPublished,
	onLocked,
	onStartNew,
}: {
	open: boolean;
	onClose: () => void;
	you: You | null;
	draft: Draft;
	onPublished: (post: PublishedPost, sourceId: string) => void;
	onLocked: () => void;
	onStartNew: () => void;
}) {
	const published = draft.published;
	// A post or a P.S., and a P.S. just added: where it went (both start over each time the sheet opens).
	const [kind, setKind] = useState<Kind>(() => (draft.answering?.as === "ps" ? "ps" : "post"));
	const [postscriptUnder, setPostscriptUnder] = useState<Piece | null>(null);
	const [wasOpen, setWasOpen] = useState(open);
	if (open !== wasOpen) {
		setWasOpen(open);
		if (open) {
			// Started from a post's page as a P.S.: P.S. chosen before PublishStep mounts (lib/answering.ts).
			setKind(draft.answering?.as === "ps" ? "ps" : "post");
			setPostscriptUnder(null);
		}
	}
	const changed = published ? draft.text !== published.markdown : true;
	const fixing = Boolean(published && changed && fixable(published));
	// Already up as it is: say so, rather than offering to publish it again.
	const showingPublished = Boolean(published && !changed);

	let title = "Publish";
	let body: React.ReactNode;
	if (postscriptUnder) {
		title = "Your P.S. is up";
		body = <PostscriptAddedStep under={postscriptUnder} onClose={onClose} />;
	} else if (showingPublished && published) {
		title = "Published";
		body = <PublishedStep post={published} onStartNew={onStartNew} onClose={onClose} />;
	} else if (!you) {
		body = <p className="publish-quiet">Checking who you are…</p>;
	} else if (!you.user) {
		body = (
			<>
				<p className="publish-message">Your draft stays here while you sign in.</p>
				<SignInPrompt action="publish" />
			</>
		);
	} else if (!you.user.author) {
		title = "How you'll appear";
		body = <AuthorStep accountName={you.user.name} />;
	} else {
		title = fixing ? "Fix" : kind === "ps" ? "Add a P.S." : "Publish";
		body = (
			<PublishStep
				key={open ? "open" : "closed"}
				open={open}
				draft={draft}
				kind={kind}
				onKind={setKind}
				fixing={fixing}
				author={you.user.author}
				onPublished={onPublished}
				onLocked={onLocked}
				onPostscript={(under) => {
					setPostscriptUnder(under);
					onStartNew();
				}}
			/>
		);
	}

	return (
		<Sheet open={open} onClose={onClose} title={title}>
			{body}
		</Sheet>
	);
}

/** Your first post: the name readers see, and a short handle (once). */
function AuthorStep({ accountName }: { accountName: string }) {
	const [name, setName] = useState(accountName);
	const [handle, setHandle] = useState(suggestedHandle(accountName));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function save(event: React.FormEvent) {
		event.preventDefault();
		setBusy(true);
		setError(null);
		try {
			await api("author", "POST", { name, handle });
			await refreshYou();
		} catch (failure) {
			setError((failure as Error).message);
			setBusy(false);
		}
	}

	return (
		<form className="publish-form" onSubmit={save}>
			<p className="publish-message">
				This is your first post here. Choose the name readers see on your posts, and a short handle.
			</p>
			<label className="publish-field">
				<span>Name</span>
				<input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required disabled={busy} />
			</label>
			<label className="publish-field">
				<span>Handle</span>
				<input
					value={handle}
					onChange={(e) => setHandle(e.target.value.replace(/^@/, "").toLowerCase())}
					maxLength={30}
					required
					autoCapitalize="none"
					autoCorrect="off"
					spellCheck={false}
					disabled={busy}
				/>
			</label>
			<p className="publish-fine">A handle is 2 to 30 letters, numbers, - or _. Your page will be /@{handle || "handle"}.</p>
			{error && <p className="publish-error">{error}</p>}
			<div className="publish-buttons">
				<button type="submit" className="publish-primary" disabled={busy || !name.trim() || handle.length < 2}>
					{busy ? "Saving…" : "Continue"}
				</button>
			</div>
		</form>
	);
}

/**
 * Publish (or Fix): how it starts in the feed, the checks, the promise.
 * Or, chosen at the top, a P.S.: the draft as a short note under one of
 * your posts. A new post can respond to another; a fix can't change that.
 * It stays in the sheet while the sheet is closed (so the sheet leaves with
 * it on), and asks the site nothing until it's open: the draft changes on
 * every keystroke.
 */
function PublishStep({
	open,
	draft,
	kind,
	onKind,
	fixing,
	author,
	onPublished,
	onLocked,
	onPostscript,
}: {
	open: boolean;
	draft: Draft;
	kind: Kind;
	onKind: (kind: Kind) => void;
	fixing: boolean;
	author: { name: string; handle: string };
	onPublished: (post: PublishedPost, sourceId: string) => void;
	onLocked: () => void;
	onPostscript: (under: Piece) => void;
}) {
	const postscript = kind === "ps" && !fixing;
	const [preview, setPreview] = useState<Preview | null>(null);
	const [pledged, setPledged] = useState(false);
	const [anyway, setAnyway] = useState(false);
	// Started from a post's page: its link already in (lib/answering.ts).
	const answering = draft.answering;
	const [respondsToLink, setRespondsToLink] = useState(() => (answering && answering.as !== "ps" ? answeringLink(answering) : ""));
	const [postscriptLink, setPostscriptLink] = useState(() => (answering?.as === "ps" ? answeringLink(answering) : ""));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const pictures = open ? imageSources(draft.text).length : 0;
	const respondsTo = usePiece(open && !fixing ? respondsToLink : "");
	const under = usePiece(open ? postscriptLink : "");

	useEffect(() => {
		if (!open || postscript) return;
		let current = true;
		api<Preview>("preview", "POST", { markdown: draft.text })
			.then((answer) => current && setPreview(answer))
			.catch((failure) => current && setError((failure as Error).message));
		return () => {
			current = false;
		};
	}, [open, postscript, draft.text]);

	// A post: the checks.
	const duplicate = !fixing ? preview?.duplicate : null;
	const blocked = !fixing && Boolean(preview?.limitReached);
	// A pasted link has to be found first (or cleared).
	const respondsToReady = fixing || !respondsToLink.trim() || respondsTo.piece !== null;
	const canPublish =
		Boolean(preview?.title) && pictures === 0 && pledged && !blocked && (!duplicate || anyway) && respondsToReady && !busy;

	// A P.S.: under one of yours, short, words only.
	const words = open && postscript ? wordsIn(draft.text) : 0;
	const postscriptIssue =
		words === 0
			? "Write the P.S. first."
			: words > PS_MAX_WORDS
				? `${words} of ${PS_MAX_WORDS} words. For more, publish a new post that responds to it.`
				: pictures > 0
					? "A P.S. is words only. For pictures, publish a new post that responds to it."
					: null;
	const underYours = under.piece?.yours ? under.piece : null;
	const underProblem =
		under.piece && !under.piece.yours
			? `That's ${under.piece.author.name}'s post. A P.S. goes under one of yours; to answer theirs, publish a new post that responds to it.`
			: under.problem;
	const canAdd = Boolean(underYours) && !postscriptIssue && pledged && !busy;

	async function publish() {
		setBusy(true);
		setError(null);
		// Locked, or never published: a new post, under a new id when the old one is taken.
		const sourceId = draft.published && !fixing ? `web-${crypto.randomUUID().replace(/-/g, "")}` : draft.sourceId;
		try {
			const post = await api<Published>("posts", "PUT", {
				sourceId,
				markdown: draft.text,
				...(respondsTo.piece && !fixing ? { respondsTo: respondsTo.piece.id } : {}),
				pledge: true,
			});
			onPublished({ id: post.id, url: post.url, title: post.title, fixableUntil: post.fixableUntil, markdown: draft.text }, sourceId);
		} catch (failure) {
			if (failure instanceof ApiError && failure.status === 423) {
				onLocked();
				setError(LOCKED);
			} else {
				setError((failure as Error).message);
			}
			setBusy(false);
		}
	}

	async function addPostscript() {
		if (!underYours) return;
		setBusy(true);
		setError(null);
		try {
			await api(`posts/${underYours.id}/ps`, "POST", { body: draft.text, pledge: true });
			onPostscript(underYours);
		} catch (failure) {
			setError((failure as Error).message);
			setBusy(false);
		}
	}

	const until = draft.published?.fixableUntil ? ` until ${time(draft.published.fixableUntil)}` : "";
	// Published once and locked since: this publishes as a new post.
	const lockedPost = draft.published && !fixing ? draft.published : null;
	return (
		<div className="publish-form">
			{!fixing && (
				<div className="publish-kinds" role="radiogroup" aria-label="Publish as">
					{(["post", "ps"] as const).map((k) => (
						<button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => onKind(k)} disabled={busy}>
							{k === "post" ? "Post" : "P.S."}
						</button>
					))}
				</div>
			)}

			{postscript ? (
				<>
					<p className="publish-message">
						This draft, as a short note at the end of one of your posts, dated today. It can't be changed or removed
						afterwards.
					</p>
					<LinkField
						label="Under which of your posts?"
						link={postscriptLink}
						onLink={setPostscriptLink}
						found={underYours ? `At the end of your “${underYours.title}”.` : null}
						problem={underProblem}
						disabled={busy}
					/>
					{postscriptIssue ? (
						<p className="publish-warning">{postscriptIssue}</p>
					) : (
						<p className="publish-count">
							{words} of {PS_MAX_WORDS} words
						</p>
					)}
				</>
			) : (
				<>
					{lockedPost && (
						<div className="publish-duplicate">
							<p>
								“{lockedPost.title}” is locked now, so this publishes as a new post. To say more about it instead, add a
								P.S. under it, or answer it with a new post: copy its link to paste here.
							</p>
							<div className="publish-buttons">
								<CopyLink url={lockedPost.url} />
							</div>
						</div>
					)}
					<p className="publish-message">
						{fixing
							? `Nobody else has reacted or commented yet, so you can still fix it${until}. After that its text is locked.`
							: "This is how it starts in the feed. For 15 minutes after you publish, until someone else reacts or comments, you can still fix it. Then its text is locked, so it stays as readers saw it. Its link works at once; it joins the feed and your page when the 15 minutes are up."}
					</p>

					<div className="publish-card">
						{preview ? (
							<>
								<p className="publish-card-byline">
									{author.name} · {preview.minutes} min read
								</p>
								<p className={preview.title ? "publish-card-title" : "publish-card-title is-missing"}>
									{preview.title ?? "Untitled"}
								</p>
								{preview.opening.slice(0, 2).map((paragraph, i) => (
									<p key={i} className="publish-card-opening">
										{paragraph}
									</p>
								))}
							</>
						) : (
							<p className="publish-quiet">{error ? " " : "Reading it as the feed will…"}</p>
						)}
					</div>

					{preview && !preview.title && <p className="publish-warning">Give it a title first: a first line like “# My title”.</p>}
					{pictures > 0 && (
						<p className="publish-warning">
							{pictures === 1 ? "It has a picture" : `It has ${pictures} pictures`}: pictures can't go up from the
							browser yet. Take {pictures === 1 ? "it" : "them"} out, or publish it from <Link to="/write">Fold MD</Link>.
						</p>
					)}
					{blocked && <p className="publish-warning">{preview?.limitReached}</p>}
					{duplicate && (
						<div className="publish-duplicate">
							<p>
								You published “{duplicate.title}” on {day(duplicate.publishedAt)}.{" "}
								<a href={duplicate.url} target="_blank" rel="noreferrer">
									View it
								</a>
							</p>
							<label className="publish-check">
								<input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} disabled={busy} />
								<span>Publish this as a new post anyway</span>
							</label>
						</div>
					)}
				</>
			)}

			<label className="publish-check publish-pledge">
				<input type="checkbox" checked={pledged} onChange={(e) => setPledged(e.target.checked)} disabled={busy} />
				<span>
					<strong>I wrote this myself. No AI wrote or rewrote any of it.</strong>
					<Link to="/rules" target="_blank">
						Read the rules
					</Link>
				</span>
			</label>

			{!postscript && !fixing && (
				<LinkField
					label="Responds to a post? (optional)"
					link={respondsToLink}
					onLink={setRespondsToLink}
					found={
						respondsTo.piece
							? respondsTo.piece.yours
								? `A follow-up to your “${respondsTo.piece.title}”. That post will point forward to this one.`
								: `A reply to “${respondsTo.piece.title}” by ${respondsTo.piece.author.name}. Their post will list it under Replies.`
							: null
					}
					problem={respondsTo.problem}
					disabled={busy}
				/>
			)}

			{error && <p className="publish-error">{error}</p>}
			<div className="publish-buttons">
				{postscript ? (
					<button type="button" className="publish-primary" disabled={!canAdd} onClick={addPostscript}>
						{busy ? "Adding…" : "Add P.S."}
					</button>
				) : (
					<button type="button" className="publish-primary" disabled={!canPublish} onClick={publish}>
						{busy ? (fixing ? "Fixing…" : "Publishing…") : fixing ? "Fix" : "Publish"}
					</button>
				)}
			</div>
		</div>
	);
}

/** The P.S. is up, under one of your posts (the draft was cleared on success). */
function PostscriptAddedStep({ under, onClose }: { under: Piece; onClose: () => void }) {
	return (
		<div className="publish-form">
			<p className="publish-message">It's at the end of “{under.title}”, with today's date.</p>
			<div className="publish-buttons">
				<button type="button" className="publish-secondary" onClick={onClose}>
					Start a new post
				</button>
				<a className="publish-primary" href={`${under.url}#ps`}>
					View it
				</a>
			</div>
		</div>
	);
}

/** It's up: its link, and starting the next one. */
function PublishedStep({ post, onStartNew, onClose }: { post: PublishedPost; onStartNew: () => void; onClose: () => void }) {
	const open = fixable(post);
	return (
		<div className="publish-form">
			<p className="publish-message">
				“{post.title}” is up. Its link works at once; it joins the feed and your page when its 15 minutes are up.
				{open && post.fixableUntil
					? ` Until ${time(post.fixableUntil)}, while nobody else has reacted or commented, you can still change it here and fix it.`
					: ""}
			</p>
			<div className="publish-buttons">
				<button
					type="button"
					className="publish-secondary"
					onClick={() => {
						onStartNew();
						onClose();
					}}
				>
					Start a new post
				</button>
				<CopyLink url={post.url} />
				<a className="publish-primary" href={post.url}>
					View it
				</a>
			</div>
		</div>
	);
}
