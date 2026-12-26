import type {APIRoute} from 'astro';
import {getCollection} from 'astro:content';
import {plainMarkdown} from '../../plain-markdown';

export async function getStaticPaths() {
  const docs = await getCollection('docs');
  return docs.map((entry) => ({params: {slug: entry.id === 'readme' ? 'index' : entry.id}, props: {entry}}));
}

/** Every docs page as plain Markdown, for agents and for the Copy button. */
export const GET: APIRoute = ({props}) => new Response(plainMarkdown(props.entry.id, props.entry.body));
