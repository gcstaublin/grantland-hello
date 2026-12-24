import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

// One MDX file per section. The filename is the section's id, which is also
// saved in visitors' browsers, so avoid renaming published files.
const sections = defineCollection({
  loader: glob({ pattern: "*.mdx", base: "./src/content/sections" }),
  schema: z.strictObject({
    // Sorts the sections. The chat's menu numbers come from the sorted position.
    order: z.number(),
    // The section's name in the chat menu
    menuLabel: z.string(),
    // Words that open the section when typed in the chat, in any case
    keywords: z.array(z.string().trim().min(1).toLowerCase()),
    label: z.string(),
    title: z.string(),
    lead: z.string().optional(),
    hero: z
      .strictObject({
        src: z.string(),
        alt: z.string(),
        caption: z.string().optional(),
      })
      .optional(),
    tags: z.array(z.string()).optional(),
    misc: z
      .strictObject({ title: z.string(), items: z.array(z.string()) })
      .optional(),
    playlist: z.strictObject({ text: z.string(), embed: z.url() }).optional(),
  }),
});

export const collections = { sections };
