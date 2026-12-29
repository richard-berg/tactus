import { proxy } from './proxy.ts';

// Static assets and SPA navigation go through the assets layer and its _headers.
export default { fetch: proxy };
