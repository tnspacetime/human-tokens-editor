import { Link } from "@tanstack/react-router";
import { useCallback, useRef, useState } from "react";
import type { AnswerKind } from "../../lib/answering";
import type { PostView } from "../../lib/types";
import { Slot } from "./Slot";
import { useDismiss } from "./useDismiss";

// The reader island's pen: hover it (or tap it) and it unfolds into what you
// can write to this post, as the top island's Appearance unfolds. Someone
// else's post: a reply. Your own: a follow-up, or a P.S. under it. Each opens
// the writer in the browser with the post's link in (lib/answering.ts).
// The page is the same for everyone; whose post it is comes after
// (lib/post-view.ts), so until then it offers the reply.

const CHOICES: Record<"theirs" | "yours", { as: AnswerKind; label: string }[]> = {
	theirs: [{ as: "reply", label: "Write a reply" }],
	yours: [
		{ as: "follow-up", label: "Write a follow-up" },
		{ as: "ps", label: "Add a P.S." },
	],
};

export function Respond({ post }: { post: PostView }) {
	const [open, setOpen] = useState(false);
	const here = useRef<HTMLSpanElement>(null);
	// Opened by the mouse resting on it: a click then keeps it open rather than folding it.
	const hovered = useRef(false);
	const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
	const close = useCallback(() => setOpen(false), []);
	useDismiss(open, here, close);
	const yours = Boolean(post.viewer?.isAuthor);
	const about = { id: post.id, slug: post.slug, title: post.title, author: post.author.name };

	return (
		<span
			ref={here}
			className="reader-respond"
			onPointerEnter={(event) => {
				if (event.pointerType !== "mouse") return;
				clearTimeout(leaving.current);
				hovered.current = true;
				setOpen(true);
			}}
			onPointerLeave={(event) => {
				if (event.pointerType !== "mouse") return;
				hovered.current = false;
				leaving.current = setTimeout(close, 300);
			}}
		>
			<button
				type="button"
				className="reader-seg reader-respond-pen"
				aria-expanded={open}
				aria-controls="reader-respond"
				aria-label={yours ? "Write a follow-up or add a P.S." : "Write a reply"}
				onClick={() => setOpen(hovered.current || !open)}
			>
				<svg viewBox="0 0 16 16" aria-hidden="true">
					<path d="M10.5 2.5 13.5 5.5 6 13H3v-3z M9 4l3 3" />
				</svg>
			</button>
			<Slot open={open}>
				<span id="reader-respond" className="island-choices">
					{CHOICES[yours ? "yours" : "theirs"].map((choice) => (
						<Link key={choice.as} to="/write/web" state={{ answering: { ...about, as: choice.as } }}>
							{choice.label}
						</Link>
					))}
				</span>
			</Slot>
		</span>
	);
}
