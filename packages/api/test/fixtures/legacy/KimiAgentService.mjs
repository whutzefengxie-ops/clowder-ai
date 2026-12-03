import { registerHooks } from 'node:module';

// Compiled API suites share the same providers and caches as the historical fixture.
const fixture = new URL('./KimiAgentService.ts', import.meta.url);
const sourcePrefix = '../../../src/';
const hooks = registerHooks({
  resolve(specifier, context, next) {
    const compiled = context.parentURL === fixture.href && specifier.startsWith(sourcePrefix);
    return next(compiled ? '../../../dist/' + specifier.slice(sourcePrefix.length) : specifier, context);
  },
});

export const { KimiAgentService, resolveKimiEffortLevel } = await import(fixture.href).finally(() => hooks.deregister());
