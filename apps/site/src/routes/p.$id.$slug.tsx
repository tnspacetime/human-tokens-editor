import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { BrandMark } from "../components/BrandMark";
import { DeletePiece } from "../components/DeletePiece";
import { SeriesIsland } from "../components/island/SeriesIsland";
import { Byline } from "../components/PostCard";
import { Postscripts } from "../components/Postscripts";
import { Replies } from "../components/Replies";
import { useDeleted } from "../lib/deleted";
import { cacheHeaders, keepPost } from "../lib/keep";
import { usePostView } from "../lib/post-view";
import { share } from "../lib/share";
import { getPost } from "../server/site.functions";

// /p/<id>/<slug>: the id is permanent, the slug follows the title. An old
// or wrong slug redirects to the current one, so links never break.
export const Route = createFileRoute("/p/$id/$slug")({
	loader: async ({ params }) => {
		const post = await getPost({ data: { id: params.id, slug: params.slug } });
		if ("movedTo" in post) {
			// Kept by Cloudflare like the post (getPost): its headers don't pass through a redirect on their own.
			// Temporary (302) while the post can be fixed: the slug can still change, even back, and
			// browsers and search engines remember a permanent one. Permanent once it's settled.
			throw redirect({
				to: "/p/$id/$slug",
				params: { id: params.id, slug: post.movedTo },
				statusCode: post.fixable ? 302 : 301,
				headers: cacheHeaders(keepPost(params.id, post.fixable)),
			});
		}
		return post;
	},
	head: ({ loaderData: post }) =>
		post
			? share({
					title: post.title,
					description: post.excerpt ?? `A post by ${post.author.name}, written by a person.`,
					path: `/p/${post.id}/${post.slug}`,
					type: "article",
					article: { publishedAt: post.publishedAt, authorPath: `/@${post.author.handle}` },
					image: {
						path: `/og/p/${post.id}/${post.slug}.png`,
						alt: `${post.title} — ${post.author.name}`,
					},
				})
			: {},
	component: PostRoute,
});

function PostRoute() {
	const page = Route.useLoaderData();
	// Its stored copy outlives a delete by up to a minute: to you, who deleted it, it's gone at once (lib/deleted.ts).
	if (useDeleted().has(page.id)) return <Deleted title={page.title} handle={page.author.handle} />;
	return <Post page={page} />;
}

function Deleted({ title, handle }: { title: string; handle: string }) {
	return (
		<main className="page-narrow">
			<h1 className="empty-title">You deleted this post</h1>
			<p>
				“{title}” is off the site. <Link to="/@{$handle}" params={{ handle }}>Back to your page</Link>.
			</p>
		</main>
	);
}

function Post({ page }: { page: ReturnType<typeof Route.useLoaderData> }) {
	// The page is the same for everyone; yours (Delete, on your own post) comes after.
	const post = usePostView(page);
	// The piece's own "# Title" becomes the page's headline (what readers
	// made of it rides in the island, see ReaderIsland): its first one,
	// wherever it is (a picture or a quote can come before it).
	const body = post.html.replace(/<h1>[\s\S]*?<\/h1>\n?/, "");
	return (
		<>
		<main className="post">
			<Byline post={post} />
			{/* What this piece responds to: the author's own (a follow-up) or someone else's (a reply). */}
			{post.respondsTo && (
				<p className="post-follows">
					{post.respondsTo.own ? "Follows " : "In reply to "}
					<Link to="/p/$id/$slug" params={{ id: post.respondsTo.id, slug: post.respondsTo.slug }}>
						{post.respondsTo.title}
					</Link>
					{!post.respondsTo.own && (
						<>
							{" by "}
							<Link to="/@{$handle}" params={{ handle: post.respondsTo.author.handle }}>
								{post.respondsTo.author.name}
							</Link>
						</>
					)}
				</p>
			)}
			<h1 className="post-headline">{post.title}</h1>

			{/* The markdown is rendered on the server by @human-tokens/renderer, which
			    escapes any HTML in it; this is the same output as Fold MD's page. */}
			<article className="fold-content post-body" dangerouslySetInnerHTML={{ __html: body }} />
			{post.postscripts.length > 0 && (
				<section id="ps" className="postscripts" aria-label="Postscripts">
					<Postscripts post={post} />
				</section>
			)}
			{post.followUps.length > 0 && (
				<nav className="post-followups" aria-label="Follow-ups">
					<p className="post-followups-label">{post.followUps.length === 1 ? "There's a follow-up" : "There are follow-ups"}</p>
					{post.followUps.map((next) => (
						<Link key={next.id} to="/p/$id/$slug" params={{ id: next.id, slug: next.slug }} className="post-followup">
							{next.title}
							<span aria-hidden="true"> →</span>
						</Link>
					))}
				</nav>
			)}
			{post.replies.length > 0 && (
				<section id="replies" className="post-followups" aria-label="Replies">
					<p className="post-followups-label">{post.replies.length === 1 ? "A reply" : `${post.replies.length} replies`}</p>
					<Replies post={post} />
				</section>
			)}
			{post.viewer?.isAuthor && <DeletePiece post={post} />}
			<BrandMark className="end-mark" />
		</main>
		{/* A series: which part you're in, and the parts, at the foot. */}
		{post.chapters.length > 0 && <SeriesIsland chapters={post.chapters} />}
		</>
	);
}
