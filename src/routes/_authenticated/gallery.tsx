import { createFileRoute } from "@tanstack/react-router";
import { AlbumsScreen } from "@/components/albums-screen";

export const Route = createFileRoute("/_authenticated/gallery")({
  head: () => ({
    meta: [
      { title: "Albums — HanScope" },
      { name: "description", content: "Photos and videos captured with HanScope." },
      { property: "og:title", content: "Albums — HanScope" },
      { property: "og:description", content: "Browse captured photos and videos." },
    ],
  }),
  component: AlbumsScreen,
});
