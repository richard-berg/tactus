// The en-XA messages exist only in builds that ask for them: production gets `null`.
import type { Plugin } from 'vite';
import { formatjs } from './i18n-extract.ts';

const ID = 'virtual:tactus-pseudo-messages';
const RESOLVED = `\0${ID}`;

export function pseudoMessages(enabled: boolean): Plugin {
  return {
    name: 'tactus-pseudo-locale',
    resolveId: (id) => (id === ID ? RESOLVED : undefined),
    load(id) {
      if (id !== RESOLVED) return undefined;
      const messages = enabled
        ? formatjs([
            'compile',
            'src/i18n/messages/en.json',
            '--ast',
            '--pseudo-locale',
            'en-XA',
          ])
        : 'null';
      return `export default ${messages};`;
    },
  };
}
