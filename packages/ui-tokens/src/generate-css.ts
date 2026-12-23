import { writeFile } from 'node:fs/promises';
import { renderTokensCss, TOKENS_CSS } from './css.ts';

await writeFile(TOKENS_CSS, renderTokensCss());
