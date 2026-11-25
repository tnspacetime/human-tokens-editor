// What a draft in the browser writer answers, chosen on a post's page (the
// reader island's pen): a reply to someone else's post, or, on your own, a
// follow-up or a P.S. under it. It rides to /write/web in the history
// entry's state, not the address, and the writer keeps it with the draft.

export type AnswerKind = "reply" | "follow-up" | "ps";

export type Answering = {
	id: string;
	slug: string;
	title: string;
	author: string;
	as: AnswerKind;
};

declare module "@tanstack/react-router" {
	interface HistoryState {
		answering?: Answering;
	}
}

const KINDS: readonly AnswerKind[] = ["reply", "follow-up", "ps"];

/** A saved or passed-on value, if it is one. */
export function asAnswering(value: unknown): Answering | null {
	if (!value || typeof value !== "object") return null;
	const a = value as Record<string, unknown>;
	const text = (key: string) => typeof a[key] === "string" && (a[key] as string).length > 0;
	return text("id") && text("slug") && text("title") && text("author") && KINDS.includes(a.as as AnswerKind)
		? { id: a.id as string, slug: a.slug as string, title: a.title as string, author: a.author as string, as: a.as as AnswerKind }
		: null;
}

/** The post's link, as you'd paste it into the publish sheet. */
export const answeringLink = (a: Answering) => `${location.origin}/p/${a.id}/${a.slug}`;
