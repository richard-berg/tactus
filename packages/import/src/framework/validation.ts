// Keep the declared element type when checking readonly arrays at runtime.
// Array.isArray's type predicate would narrow them to any[].
export const isArrayValue: (value: unknown) => boolean = Array.isArray;

/** Inspect only enumerable own data properties, without invoking getters. */
export function dataProperty(object: object, key: string) {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor?.enumerable && Object.hasOwn(descriptor, 'value')
    ? descriptor
    : undefined;
}
