import { defineCollection, z } from "astro:content";
import { glob } from "astro/loaders";

const blog = defineCollection({
    loader: glob({ pattern: "**/*.md", base: "./src/content/blog" }),
    schema: z.object({
        title: z.string(),
        date: z.coerce.date(),
        description: z.string().optional(),
        /** External post: the entry points elsewhere instead of rendering
         * locally (no internal page is generated). */
        link: z.string().url().optional(),
        draft: z.boolean().optional(),
    }),
});

export const collections = { blog };