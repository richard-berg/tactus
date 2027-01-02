// Load before modules that construct object schemas. Even a caught runtime
// code-generation probe violates the SPA's Trusted Types policy.
import { z } from 'zod';

z.config({ jitless: true });
