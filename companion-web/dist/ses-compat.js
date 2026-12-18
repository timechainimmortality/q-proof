// Older Chromium WebViews (Android System WebView 124, May 2024, as on stock emulator images) give the native
// TextEncoder and TextDecoder constructors an own "arguments" property that cannot be deleted. The engine's
// security lockdown (SES, via LavaMoat) removes properties it has not vetted, and on those WebViews it stops
// with "Cannot delete property arguments of function TextEncoder()", so the engine never starts.
// Where (and only where) that quirk is present, this replaces the two globals with plain classes that pass
// every call straight to the native ones. Newer browsers are left untouched.
(() => {
  const stuck = C => { const d = C && Object.getOwnPropertyDescriptor(C, 'arguments'); return !!d && !d.configurable; };
  const define = (name, cls) => {
    Object.defineProperty(cls.prototype, Symbol.toStringTag, { value: name, configurable: true });
    Object.defineProperty(globalThis, name, { value: cls, writable: true, configurable: true, enumerable: false });
  };
  const NE = globalThis.TextEncoder, ND = globalThis.TextDecoder;
  if (stuck(NE)) {
    const native = new WeakMap();
    class TextEncoder {
      constructor() { native.set(this, new NE()); }
      get encoding() { return 'utf-8'; }
      encode(s = '') { return native.get(this).encode(s); }
      encodeInto(s, u) { return native.get(this).encodeInto(s, u); }
    }
    define('TextEncoder', TextEncoder);
  }
  if (stuck(ND)) {
    const native = new WeakMap();
    class TextDecoder {
      constructor(label, options) { native.set(this, new ND(label, options)); }
      get encoding() { return native.get(this).encoding; }
      get fatal() { return native.get(this).fatal; }
      get ignoreBOM() { return native.get(this).ignoreBOM; }
      decode(b, o) { return native.get(this).decode(b, o); }
    }
    define('TextDecoder', TextDecoder);
  }
})();
