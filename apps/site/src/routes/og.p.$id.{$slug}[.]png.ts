import { createFileRoute } from "@tanstack/react-router";
import { postCardResponse } from "../server/og.server";

// /og/p/<id>/<slug>.png: a post's social share card (server/og.server.ts).
export const Route = createFileRoute("/og/p/$id/{$slug}.png")({
	server: {
		handlers: {
			GET: ({ params }) => postCardResponse(params.id, params.slug),
		},
	},
});
