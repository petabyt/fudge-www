import type { APIContext } from "astro";
import { getCollection, type CollectionEntry } from "astro:content";

function esc(s: string): string {
    return s
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

export async function GET(context: APIContext): Promise<Response> {
    const posts = (await getCollection("blog", ({ data }) => !data.draft)).sort(
        (a: CollectionEntry<"blog">, b: CollectionEntry<"blog">) =>
            b.data.date.getTime() - a.data.date.getTime()
    );
    const site = context.site ?? new URL("https://fudge.fm");

    const items = posts
        .map((post) => {
            const url =
                post.data.link ?? new URL(`/blog/${post.id}/`, site).href;
            const desc = post.data.description
                ? `<description>${esc(post.data.description)}</description>`
                : "";
            return `    <item>
      <title>${esc(post.data.title)}</title>
      <link>${url}</link>
      <guid>${url}</guid>
      <pubDate>${post.data.date.toUTCString()}</pubDate>
      ${desc}
    </item>`;
        })
        .join("\n");

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Fudge</title>
    <link>${site.href}</link>
    <description>Connect to your Fujifilm cameras, earbuds, and more right in your browser.</description>
${items}
  </channel>
</rss>`;

    return new Response(xml, {
        headers: { "Content-Type": "application/xml; charset=utf-8" },
    });
}