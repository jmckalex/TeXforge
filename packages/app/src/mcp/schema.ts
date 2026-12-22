/**
 * The tools' argument schemas, and a validator for exactly the part of JSON Schema (2020-12) they
 * use: `type` (object, string, integer, number, boolean, array), `properties`, `required`,
 * `additionalProperties: false`, `enum`, `minimum`, `maximum`, `minLength`, `maxLength`,
 * `pattern`, `items`, `minItems`, `maxItems`. A schema using anything else is a programming error
 * (`checkSchema`, run by the tests over every tool).
 */

export interface Schema {
  type: 'object' | 'string' | 'integer' | 'number' | 'boolean' | 'array';
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: false;
  enum?: readonly (string | number)[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  items?: Schema;
  minItems?: number;
  maxItems?: number;
  default?: unknown;
}

const KNOWN = new Set(['type', 'description', 'properties', 'required', 'additionalProperties', 'enum', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'items', 'minItems', 'maxItems', 'default']);

/** Problems with a schema itself (keywords this validator does not know), for the tests. */
export function checkSchema(s: Schema, at = '$'): string[] {
  const out: string[] = [];
  for (const k of Object.keys(s)) if (!KNOWN.has(k)) out.push(`${at}: unknown keyword ${k}`);
  if (s.type === 'object' && s.additionalProperties !== false) out.push(`${at}: objects must say additionalProperties: false`);
  if (s.type === 'string' && s.maxLength === undefined && s.enum === undefined) out.push(`${at}: strings must have a maxLength`);
  if (s.type === 'array' && s.maxItems === undefined) out.push(`${at}: arrays must have maxItems`);
  for (const [k, p] of Object.entries(s.properties ?? {})) out.push(...checkSchema(p, `${at}.${k}`));
  if (s.items) out.push(...checkSchema(s.items, `${at}[]`));
  for (const r of s.required ?? []) if (!s.properties?.[r]) out.push(`${at}: required ${r} is not a property`);
  return out;
}

/** The first way `value` breaks `schema`, in words, or null when it fits. */
export function validate(schema: Schema, value: unknown, at = 'arguments'): string | null {
  switch (schema.type) {
    case 'object': {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return `${at} must be an object`;
      const v = value as Record<string, unknown>;
      for (const r of schema.required ?? []) if (v[r] === undefined) return `${at}.${r} is required`;
      for (const [k, x] of Object.entries(v)) {
        const p = schema.properties?.[k];
        if (!p) {
          if (schema.additionalProperties === false) return `${at} has an unknown property ${JSON.stringify(k.slice(0, 64))}`;
          continue;
        }
        const e = validate(p, x, `${at}.${k}`);
        if (e) return e;
      }
      return null;
    }
    case 'string': {
      if (typeof value !== 'string') return `${at} must be a string`;
      if (schema.enum && !schema.enum.includes(value)) return `${at} must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(', ')}`;
      if (schema.minLength !== undefined && value.length < schema.minLength) return `${at} must have at least ${schema.minLength} characters`;
      if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${at} must have at most ${schema.maxLength} characters`;
      if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) return `${at} has the wrong form`;
      return null;
    }
    case 'integer':
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${at} must be a number`;
      if (schema.type === 'integer' && !Number.isInteger(value)) return `${at} must be a whole number`;
      if (schema.enum && !schema.enum.includes(value)) return `${at} must be one of ${schema.enum.join(', ')}`;
      if (schema.minimum !== undefined && value < schema.minimum) return `${at} must be at least ${schema.minimum}`;
      if (schema.maximum !== undefined && value > schema.maximum) return `${at} must be at most ${schema.maximum}`;
      return null;
    }
    case 'boolean':
      return typeof value === 'boolean' ? null : `${at} must be true or false`;
    case 'array': {
      if (!Array.isArray(value)) return `${at} must be an array`;
      if (schema.minItems !== undefined && value.length < schema.minItems) return `${at} must have at least ${schema.minItems} items`;
      if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${at} must have at most ${schema.maxItems} items`;
      if (schema.items) {
        for (let i = 0; i < value.length; i++) {
          const e = validate(schema.items, value[i], `${at}[${i}]`);
          if (e) return e;
        }
      }
      return null;
    }
  }
}
