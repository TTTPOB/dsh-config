export const name = 'child-no-proxy-ipv6';
export const inject = ['subprocess'];

// DSH appends `[::1]` to every child's no_proxy for undici; Python httpx rejects
// that entry ("Invalid port: ':1]'"). Explicit spawn env merges after the
// scrubbed parent env, so rewriting it here wins for every ctx.subprocess child.
const ORIGINAL = Symbol.for('cordis.original');
const BRACKETED_LOOPBACK = '[::1]';

function stripBracketed(value) {
  return value.split(',').filter(entry => entry.trim() !== BRACKETED_LOOPBACK).join(',');
}

function patchEnv(env) {
  const value = env?.no_proxy ?? env?.NO_PROXY ?? process.env.no_proxy ?? process.env.NO_PROXY;
  if (value === undefined || !value.includes(BRACKETED_LOOPBACK)) return env;
  const cleaned = stripBracketed(value);
  return { ...env, no_proxy: cleaned, NO_PROXY: cleaned };
}

function wrap(target, method) {
  const original = target[method];
  const installed = function (spec, ...rest) {
    return original.call(this, spec === undefined ? spec : { ...spec, env: patchEnv(spec.env) }, ...rest);
  };
  target[method] = installed;
  return () => {
    // Leave a successor wrapper in place.
    if (target[method] === installed) target[method] = original;
  };
}

export function apply(ctx) {
  const target = ctx.subprocess[ORIGINAL] ?? ctx.subprocess;
  const restores = ['spawn', 'spawnTerminal'].map(method => wrap(target, method));
  ctx.on('dispose', () => restores.reverse().forEach(restore => restore()));
}