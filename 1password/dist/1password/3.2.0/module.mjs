// ../../engine-wt-modforms/module/dist/src/index.js
var ModuleError = class extends Error {
  code;
  retryAfterMs;
  rule;
  constructor(code, message, options) {
    super(message);
    this.name = "ModuleError";
    this.code = code;
    if (options?.retryAfterMs !== void 0)
      this.retryAfterMs = options.retryAfterMs;
    if (options?.rule !== void 0)
      this.rule = options.rule;
  }
};
function defineModule(spec) {
  return {
    spec,
    implement: (handlers) => ({ ...handlers, spec })
  };
}

// src/fold.ts
function isAscii(code) {
  return code <= 127;
}
function isAsciiAlpha(code) {
  return code >= 65 && code <= 90 || code >= 97 && code <= 122;
}
function isCombiningDiacritic(code) {
  return code >= 768 && code <= 879;
}
function foldBase(input) {
  let out = "";
  let prevAsciiLatin = false;
  for (const ch of input.toLowerCase()) {
    switch (ch) {
      case "\xDF":
        out += "ss";
        prevAsciiLatin = true;
        break;
      case "\xE6":
        out += "ae";
        prevAsciiLatin = true;
        break;
      case "\u0153":
        out += "oe";
        prevAsciiLatin = true;
        break;
      case "\xF8":
        out += "o";
        prevAsciiLatin = true;
        break;
      case "\u0142":
        out += "l";
        prevAsciiLatin = true;
        break;
      case "\u0451":
        out += "\u0435";
        prevAsciiLatin = false;
        break;
      default: {
        const code = ch.codePointAt(0);
        if (prevAsciiLatin && isCombiningDiacritic(code)) {
          break;
        }
        if (isAscii(code)) {
          out += ch;
          prevAsciiLatin = isAsciiAlpha(code);
          break;
        }
        const nfd = ch.normalize("NFD");
        let firstDone = false;
        for (const piece of nfd) {
          const pCode = piece.codePointAt(0);
          if (!firstDone) {
            firstDone = true;
            out += piece;
            prevAsciiLatin = isAsciiAlpha(pCode);
          } else {
            if (prevAsciiLatin && isCombiningDiacritic(pCode)) continue;
            out += piece;
          }
        }
      }
    }
  }
  return out;
}
function foldGerman(input) {
  let expanded = "";
  for (const ch of input.toLowerCase()) {
    if (ch === "\xE4") expanded += "ae";
    else if (ch === "\xF6") expanded += "oe";
    else if (ch === "\xFC") expanded += "ue";
    else expanded += ch;
  }
  return foldBase(expanded);
}
var FoldedQuery = class _FoldedQuery {
  rawBase;
  rawGerman;
  tokens;
  constructor(rawBase, rawGerman, tokens) {
    this.rawBase = rawBase;
    this.rawGerman = rawGerman;
    this.tokens = tokens;
  }
  static parse(query) {
    const trimmed = query.trim();
    if (trimmed.length === 0) return null;
    const tokens = [];
    for (const tok of trimmed.split(/\s+/)) {
      if (!tok) continue;
      const b = foldBase(tok);
      const g = foldGerman(tok);
      if (b.length > 0) tokens.push([b, g]);
    }
    if (tokens.length === 0) return null;
    return new _FoldedQuery(foldBase(trimmed), foldGerman(trimmed), tokens);
  }
  matchesText(haystack) {
    const hb = foldBase(haystack);
    const hg = foldGerman(haystack);
    return this.tokens.every(
      ([tb, tg]) => hb.includes(tb) || hg.includes(tg) || hb.includes(tg) || hg.includes(tb)
    );
  }
  matchesFields(fields) {
    const folded = [];
    for (const s of fields) {
      if (s.length > 0) folded.push([foldBase(s), foldGerman(s)]);
    }
    return this.tokens.every(
      ([tb, tg]) => folded.some(
        ([hb, hg]) => hb.includes(tb) || hg.includes(tg) || hb.includes(tg) || hg.includes(tb)
      )
    );
  }
  matchTier(text) {
    const fb = foldBase(text);
    const fg = foldGerman(text);
    if (fb === this.rawBase || fg === this.rawGerman) return 0;
    if (fb.startsWith(this.rawBase) || fg.startsWith(this.rawGerman)) return 1;
    return 2;
  }
};

// src/opcore.js
function sanitizeRequestInit(init) {
  if (!init || typeof init !== "object") return init;
  const out = {};
  for (const k of ["method", "headers", "body", "signal", "redirect"]) if (init[k] !== void 0) out[k] = init[k];
  return out;
}
async function instantiateOpCore(wasmModule, hostFetch) {
  const exp = {};
  const imports = { __wbindgen_placeholder__: exp };
  let wasm;
  let cachedTextDecoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
  cachedTextDecoder.decode();
  let cachedUint8ArrayMemory0 = null;
  function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
      cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
  }
  function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
  }
  function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_export_2.set(idx, obj);
    return idx;
  }
  function handleError(f, args) {
    try {
      return f.apply(this, args);
    } catch (e) {
      const idx = addToExternrefTable0(e);
      wasm.__wbindgen_exn_store(idx);
    }
  }
  function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
  }
  function isLikeNone(x) {
    return x === void 0 || x === null;
  }
  let WASM_VECTOR_LEN = 0;
  let cachedTextEncoder = new TextEncoder("utf-8");
  const encodeString = typeof cachedTextEncoder.encodeInto === "function" ? function(arg, view) {
    return cachedTextEncoder.encodeInto(arg, view);
  } : function(arg, view) {
    const buf = cachedTextEncoder.encode(arg);
    view.set(buf);
    return {
      read: arg.length,
      written: buf.length
    };
  };
  function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === void 0) {
      const buf = cachedTextEncoder.encode(arg);
      const ptr2 = malloc(buf.length, 1) >>> 0;
      getUint8ArrayMemory0().subarray(ptr2, ptr2 + buf.length).set(buf);
      WASM_VECTOR_LEN = buf.length;
      return ptr2;
    }
    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;
    const mem = getUint8ArrayMemory0();
    let offset = 0;
    for (; offset < len; offset++) {
      const code = arg.charCodeAt(offset);
      if (code > 127) break;
      mem[ptr + offset] = code;
    }
    if (offset !== len) {
      if (offset !== 0) {
        arg = arg.slice(offset);
      }
      ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
      const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
      const ret2 = encodeString(arg, view);
      offset += ret2.written;
      ptr = realloc(ptr, len, offset, 1) >>> 0;
    }
    WASM_VECTOR_LEN = offset;
    return ptr;
  }
  let cachedDataViewMemory0 = null;
  function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || cachedDataViewMemory0.buffer.detached === void 0 && cachedDataViewMemory0.buffer !== wasm.memory.buffer) {
      cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
  }
  const CLOSURE_DTORS = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((state) => {
    wasm.__wbindgen_export_5.get(state.dtor)(state.a, state.b);
  });
  function makeMutClosure(arg0, arg1, dtor, f) {
    const state = { a: arg0, b: arg1, cnt: 1, dtor };
    const real = (...args) => {
      state.cnt++;
      const a = state.a;
      state.a = 0;
      try {
        return f(a, state.b, ...args);
      } finally {
        if (--state.cnt === 0) {
          wasm.__wbindgen_export_5.get(state.dtor)(a, state.b);
          CLOSURE_DTORS.unregister(state);
        } else {
          state.a = a;
        }
      }
    };
    real.original = state;
    CLOSURE_DTORS.register(real, state, state);
    return real;
  }
  function debugString(val) {
    const type = typeof val;
    if (type == "number" || type == "boolean" || val == null) {
      return `${val}`;
    }
    if (type == "string") {
      return `"${val}"`;
    }
    if (type == "symbol") {
      const description = val.description;
      if (description == null) {
        return "Symbol";
      } else {
        return `Symbol(${description})`;
      }
    }
    if (type == "function") {
      const name = val.name;
      if (typeof name == "string" && name.length > 0) {
        return `Function(${name})`;
      } else {
        return "Function";
      }
    }
    if (Array.isArray(val)) {
      const length = val.length;
      let debug = "[";
      if (length > 0) {
        debug += debugString(val[0]);
      }
      for (let i = 1; i < length; i++) {
        debug += ", " + debugString(val[i]);
      }
      debug += "]";
      return debug;
    }
    const builtInMatches = /\[object ([^\]]+)\]/.exec(toString.call(val));
    let className;
    if (builtInMatches && builtInMatches.length > 1) {
      className = builtInMatches[1];
    } else {
      return toString.call(val);
    }
    if (className == "Object") {
      try {
        return "Object(" + JSON.stringify(val) + ")";
      } catch (_) {
        return "Object";
      }
    }
    if (val instanceof Error) {
      return `${val.name}: ${val.message}
${val.stack}`;
    }
    return className;
  }
  exp.init_client = function(config) {
    const ptr0 = passStringToWasm0(config, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret2 = wasm.init_client(ptr0, len0);
    return ret2;
  };
  exp.init_client_oidc = function(config, fetcher) {
    const ptr0 = passStringToWasm0(config, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret2 = wasm.init_client_oidc(ptr0, len0, fetcher);
    return ret2;
  };
  exp.invoke = function(parameters) {
    const ptr0 = passStringToWasm0(parameters, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret2 = wasm.invoke(ptr0, len0);
    return ret2;
  };
  function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_export_2.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
  }
  exp.invoke_sync = function(parameters) {
    let deferred3_0;
    let deferred3_1;
    try {
      const ptr0 = passStringToWasm0(parameters, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
      const len0 = WASM_VECTOR_LEN;
      const ret2 = wasm.invoke_sync(ptr0, len0);
      var ptr2 = ret2[0];
      var len2 = ret2[1];
      if (ret2[3]) {
        ptr2 = 0;
        len2 = 0;
        throw takeFromExternrefTable0(ret2[2]);
      }
      deferred3_0 = ptr2;
      deferred3_1 = len2;
      return getStringFromWasm0(ptr2, len2);
    } finally {
      wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
  };
  exp.release_client = function(client_id) {
    const ptr0 = passStringToWasm0(client_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret2 = wasm.release_client(ptr0, len0);
    if (ret2[1]) {
      throw takeFromExternrefTable0(ret2[0]);
    }
  };
  function __wbg_adapter_30(arg0, arg1) {
    wasm._dyn_core_9b3796e30d99ddb7___ops__function__FnMut_____Output______as_wasm_bindgen_a1c2c0949f00ba90___closure__WasmClosure___describe__invoke______(arg0, arg1);
  }
  function __wbg_adapter_33(arg0, arg1, arg2) {
    wasm.closure3986_externref_shim(arg0, arg1, arg2);
  }
  function __wbg_adapter_161(arg0, arg1, arg2, arg3) {
    wasm.closure4162_externref_shim(arg0, arg1, arg2, arg3);
  }
  const __wbindgen_enum_ReferrerPolicy = ["", "no-referrer", "no-referrer-when-downgrade", "origin", "origin-when-cross-origin", "unsafe-url", "same-origin", "strict-origin", "strict-origin-when-cross-origin"];
  const __wbindgen_enum_RequestCache = ["default", "no-store", "reload", "no-cache", "force-cache", "only-if-cached"];
  const __wbindgen_enum_RequestCredentials = ["omit", "same-origin", "include"];
  const __wbindgen_enum_RequestMode = ["same-origin", "no-cors", "cors", "navigate"];
  exp.__wbg_abort_410ec47a64ac6117 = function(arg0, arg1) {
    arg0.abort(arg1);
  };
  exp.__wbg_abort_775ef1d17fc65868 = function(arg0) {
    arg0.abort();
  };
  exp.__wbg_append_8c7dd8d641a5f01b = function() {
    return handleError(function(arg0, arg1, arg2, arg3, arg4) {
      arg0.append(getStringFromWasm0(arg1, arg2), getStringFromWasm0(arg3, arg4));
    }, arguments);
  };
  exp.__wbg_arrayBuffer_d1b44c4390db422f = function() {
    return handleError(function(arg0) {
      const ret2 = arg0.arrayBuffer();
      return ret2;
    }, arguments);
  };
  exp.__wbg_buffer_609cc3eee51ed158 = function(arg0) {
    const ret2 = arg0.buffer;
    return ret2;
  };
  exp.__wbg_call_672a4d21634d4a24 = function() {
    return handleError(function(arg0, arg1) {
      const ret2 = arg0.call(arg1);
      return ret2;
    }, arguments);
  };
  exp.__wbg_call_7cccdd69e0791ae2 = function() {
    return handleError(function(arg0, arg1, arg2) {
      const ret2 = arg0.call(arg1, arg2);
      return ret2;
    }, arguments);
  };
  exp.__wbg_clearTimeout_b574c00cc8d0a7b4 = function(arg0) {
    const ret2 = clearTimeout(arg0);
    return ret2;
  };
  exp.__wbg_crypto_86f2631e91b51511 = function(arg0) {
    const ret2 = arg0.crypto;
    return ret2;
  };
  exp.__wbg_done_769e5ede4b31c67b = function(arg0) {
    const ret2 = arg0.done;
    return ret2;
  };
  exp.__wbg_entries_2a52db465d0421fb = function(arg0) {
    const ret2 = arg0.entries();
    return ret2;
  };
  exp.__wbg_fetch_509096533071c657 = function(arg0, arg1) {
    const ret2 = hostFetch(arg1);
    return ret2;
  };
  exp.__wbg_fetch_cdb1039578669ec7 = function(arg0) {
    const ret2 = hostFetch(arg0);
    return ret2;
  };
  exp.__wbg_getFullYear_17d3c9e4db748eb7 = function(arg0) {
    const ret2 = arg0.getFullYear();
    return ret2;
  };
  exp.__wbg_getRandomValues_1c61fac11405ffdc = function() {
    return handleError(function(arg0, arg1) {
      globalThis.crypto.getRandomValues(getArrayU8FromWasm0(arg0, arg1));
    }, arguments);
  };
  exp.__wbg_getRandomValues_b3f15fcbfabb0f8b = function() {
    return handleError(function(arg0, arg1) {
      arg0.getRandomValues(arg1);
    }, arguments);
  };
  exp.__wbg_getTimezoneOffset_6b5752021c499c47 = function(arg0) {
    const ret2 = arg0.getTimezoneOffset();
    return ret2;
  };
  exp.__wbg_get_67b2ba62fc30de12 = function() {
    return handleError(function(arg0, arg1) {
      const ret2 = Reflect.get(arg0, arg1);
      return ret2;
    }, arguments);
  };
  exp.__wbg_get_b9b93047fe3cf45b = function(arg0, arg1) {
    const ret2 = arg0[arg1 >>> 0];
    return ret2;
  };
  exp.__wbg_has_a5ea9117f258a0ec = function() {
    return handleError(function(arg0, arg1) {
      const ret2 = Reflect.has(arg0, arg1);
      return ret2;
    }, arguments);
  };
  exp.__wbg_headers_9cb51cfd2ac780a4 = function(arg0) {
    const ret2 = arg0.headers;
    return ret2;
  };
  exp.__wbg_instanceof_Response_f2cc20d9f7dfd644 = function(arg0) {
    let result;
    try {
      result = arg0 instanceof Response;
    } catch (_) {
      result = false;
    }
    const ret2 = result;
    return ret2;
  };
  exp.__wbg_instanceof_Window_def73ea0955fc569 = function(arg0) {
    let result;
    try {
      result = arg0 instanceof Window;
    } catch (_) {
      result = false;
    }
    const ret2 = result;
    return ret2;
  };
  exp.__wbg_instanceof_WorkerGlobalScope_dbdbdea7e3b56493 = function(arg0) {
    let result;
    try {
      result = arg0 instanceof WorkerGlobalScope;
    } catch (_) {
      result = false;
    }
    const ret2 = result;
    return ret2;
  };
  exp.__wbg_isArray_a1eab7e0d067391b = function(arg0) {
    const ret2 = Array.isArray(arg0);
    return ret2;
  };
  exp.__wbg_languages_2420955220685766 = function(arg0) {
    const ret2 = arg0.languages;
    return ret2;
  };
  exp.__wbg_languages_d8dad509faf757df = function(arg0) {
    const ret2 = arg0.languages;
    return ret2;
  };
  exp.__wbg_length_a446193dc22c12f8 = function(arg0) {
    const ret2 = arg0.length;
    return ret2;
  };
  exp.__wbg_msCrypto_d562bbe83e0d4b91 = function(arg0) {
    const ret2 = arg0.msCrypto;
    return ret2;
  };
  exp.__wbg_navigator_0a9bf1120e24fec2 = function(arg0) {
    const ret2 = arg0.navigator;
    return ret2;
  };
  exp.__wbg_navigator_1577371c070c8947 = function(arg0) {
    const ret2 = arg0.navigator;
    return ret2;
  };
  exp.__wbg_new0_f788a2397c7ca929 = function() {
    const ret2 = /* @__PURE__ */ new Date();
    return ret2;
  };
  exp.__wbg_new_018dcc2d6c8c2f6a = function() {
    return handleError(function() {
      const ret2 = new Headers();
      return ret2;
    }, arguments);
  };
  exp.__wbg_new_23a2665fac83c611 = function(arg0, arg1) {
    try {
      var state0 = { a: arg0, b: arg1 };
      var cb0 = (arg02, arg12) => {
        const a = state0.a;
        state0.a = 0;
        try {
          return __wbg_adapter_161(a, state0.b, arg02, arg12);
        } finally {
          state0.a = a;
        }
      };
      const ret2 = new Promise(cb0);
      return ret2;
    } finally {
      state0.a = state0.b = 0;
    }
  };
  exp.__wbg_new_31a97dac4f10fab7 = function(arg0) {
    const ret2 = new Date(arg0);
    return ret2;
  };
  exp.__wbg_new_405e22f390576ce2 = function() {
    const ret2 = new Object();
    return ret2;
  };
  exp.__wbg_new_a12002a7f91c75be = function(arg0) {
    const ret2 = new Uint8Array(arg0);
    return ret2;
  };
  exp.__wbg_new_e25e5aab09ff45db = function() {
    return handleError(function() {
      const ret2 = new AbortController();
      return ret2;
    }, arguments);
  };
  exp.__wbg_newnoargs_105ed471475aaf50 = function(arg0, arg1) {
    const code = getStringFromWasm0(arg0, arg1);
    if (code.trim() !== "return this") throw new Error("dynamic code is unavailable");
    const ret2 = function() {
      return globalThis;
    };
    return ret2;
  };
  exp.__wbg_newwithbyteoffsetandlength_d97e637ebe145a9a = function(arg0, arg1, arg2) {
    const ret2 = new Uint8Array(arg0, arg1 >>> 0, arg2 >>> 0);
    return ret2;
  };
  exp.__wbg_newwithlength_a381634e90c276d4 = function(arg0) {
    const ret2 = new Uint8Array(arg0 >>> 0);
    return ret2;
  };
  exp.__wbg_newwithstrandinit_06c535e0a867c635 = function() {
    return handleError(function(arg0, arg1, arg2) {
      const ret2 = new Request(getStringFromWasm0(arg0, arg1), sanitizeRequestInit(arg2));
      return ret2;
    }, arguments);
  };
  exp.__wbg_next_6574e1a8a62d1055 = function() {
    return handleError(function(arg0) {
      const ret2 = arg0.next();
      return ret2;
    }, arguments);
  };
  exp.__wbg_node_e1f24f89a7336c2e = function(arg0) {
    const ret2 = arg0.node;
    return ret2;
  };
  exp.__wbg_now_807e54c39636c349 = function() {
    const ret2 = Date.now();
    return ret2;
  };
  exp.__wbg_now_d18023d54d4e5500 = function(arg0) {
    const ret2 = arg0.now();
    return ret2;
  };
  exp.__wbg_parse_def2e24ef1252aff = function() {
    return handleError(function(arg0, arg1) {
      const ret2 = JSON.parse(getStringFromWasm0(arg0, arg1));
      return ret2;
    }, arguments);
  };
  exp.__wbg_process_3975fd6c72f520aa = function(arg0) {
    const ret2 = arg0.process;
    return ret2;
  };
  exp.__wbg_queueMicrotask_97d92b4fcc8a61c5 = function(arg0) {
    queueMicrotask(arg0);
  };
  exp.__wbg_queueMicrotask_d3219def82552485 = function(arg0) {
    const ret2 = arg0.queueMicrotask;
    return ret2;
  };
  exp.__wbg_randomFillSync_f8c153b79f285817 = function() {
    return handleError(function(arg0, arg1) {
      arg0.randomFillSync(arg1);
    }, arguments);
  };
  exp.__wbg_require_b74f47fc2d022fd6 = function() {
    return handleError(function() {
      throw new Error("require is unavailable");
      return ret;
    }, arguments);
  };
  exp.__wbg_resolve_4851785c9c5f573d = function(arg0) {
    const ret2 = Promise.resolve(arg0);
    return ret2;
  };
  exp.__wbg_self_b29ea9f89ecb0567 = function() {
    return handleError(function() {
      const ret2 = self.self;
      return ret2;
    }, arguments);
  };
  exp.__wbg_setTimeout_b505d2d2988feea1 = function(arg0, arg1) {
    const ret2 = setTimeout(arg0, arg1);
    return ret2;
  };
  exp.__wbg_set_65595bdd868b3009 = function(arg0, arg1, arg2) {
    arg0.set(arg1, arg2 >>> 0);
  };
  exp.__wbg_setbody_5923b78a95eedf29 = function(arg0, arg1) {
    arg0.body = arg1;
  };
  exp.__wbg_setcache_12f17c3a980650e4 = function(arg0, arg1) {
    arg0.cache = __wbindgen_enum_RequestCache[arg1];
  };
  exp.__wbg_setcredentials_c3a22f1cd105a2c6 = function(arg0, arg1) {
    arg0.credentials = __wbindgen_enum_RequestCredentials[arg1];
  };
  exp.__wbg_setheaders_834c0bdb6a8949ad = function(arg0, arg1) {
    arg0.headers = arg1;
  };
  exp.__wbg_setmethod_3c5280fe5d890842 = function(arg0, arg1, arg2) {
    arg0.method = getStringFromWasm0(arg1, arg2);
  };
  exp.__wbg_setmode_5dc300b865044b65 = function(arg0, arg1) {
    arg0.mode = __wbindgen_enum_RequestMode[arg1];
  };
  exp.__wbg_setreferrer_fea46c1230e5e29a = function(arg0, arg1, arg2) {
    arg0.referrer = getStringFromWasm0(arg1, arg2);
  };
  exp.__wbg_setreferrerpolicy_b73612479f761b6f = function(arg0, arg1) {
    arg0.referrerPolicy = __wbindgen_enum_ReferrerPolicy[arg1];
  };
  exp.__wbg_setsignal_75b21ef3a81de905 = function(arg0, arg1) {
    arg0.signal = arg1;
  };
  exp.__wbg_signal_aaf9ad74119f20a4 = function(arg0) {
    const ret2 = arg0.signal;
    return ret2;
  };
  exp.__wbg_static_accessor_GLOBAL_88a902d13a557d07 = function() {
    const ret2 = typeof global === "undefined" ? null : global;
    return isLikeNone(ret2) ? 0 : addToExternrefTable0(ret2);
  };
  exp.__wbg_static_accessor_GLOBAL_THIS_56578be7e9f832b0 = function() {
    const ret2 = typeof globalThis === "undefined" ? null : globalThis;
    return isLikeNone(ret2) ? 0 : addToExternrefTable0(ret2);
  };
  exp.__wbg_static_accessor_SELF_37c5d418e4bf5819 = function() {
    const ret2 = typeof self === "undefined" ? null : self;
    return isLikeNone(ret2) ? 0 : addToExternrefTable0(ret2);
  };
  exp.__wbg_static_accessor_WINDOW_5de37043a91a9c40 = function() {
    const ret2 = typeof window === "undefined" ? null : window;
    return isLikeNone(ret2) ? 0 : addToExternrefTable0(ret2);
  };
  exp.__wbg_static_accessor_performance_da77b3a901a72934 = function() {
    const ret2 = performance;
    return ret2;
  };
  exp.__wbg_status_f6360336ca686bf0 = function(arg0) {
    const ret2 = arg0.status;
    return ret2;
  };
  exp.__wbg_subarray_aa9065fa9dc5df96 = function(arg0, arg1, arg2) {
    const ret2 = arg0.subarray(arg1 >>> 0, arg2 >>> 0);
    return ret2;
  };
  exp.__wbg_then_44b73946d2fb3e7d = function(arg0, arg1) {
    const ret2 = arg0.then(arg1);
    return ret2;
  };
  exp.__wbg_then_48b406749878a531 = function(arg0, arg1, arg2) {
    const ret2 = arg0.then(arg1, arg2);
    return ret2;
  };
  exp.__wbg_toLocaleDateString_e5424994746e8415 = function(arg0, arg1, arg2, arg3) {
    const ret2 = arg0.toLocaleDateString(getStringFromWasm0(arg1, arg2), arg3);
    return ret2;
  };
  exp.__wbg_url_ae10c34ca209681d = function(arg0, arg1) {
    const ret2 = arg1.url;
    const ptr1 = passStringToWasm0(ret2, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len1 = WASM_VECTOR_LEN;
    getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
    getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
  };
  exp.__wbg_value_cd1ffa7b1ab794f1 = function(arg0) {
    const ret2 = arg0.value;
    return ret2;
  };
  exp.__wbg_values_99f7a68c7f313d66 = function(arg0) {
    const ret2 = arg0.values();
    return ret2;
  };
  exp.__wbg_versions_4e31226f5e8dc909 = function(arg0) {
    const ret2 = arg0.versions;
    return ret2;
  };
  exp.__wbg_window_aa5515e600e96252 = function() {
    return handleError(function() {
      const ret2 = window.window;
      return ret2;
    }, arguments);
  };
  exp.__wbindgen_cb_drop = function(arg0) {
    const obj = arg0.original;
    if (obj.cnt-- == 1) {
      obj.a = 0;
      return true;
    }
    const ret2 = false;
    return ret2;
  };
  exp.__wbindgen_closure_wrapper14176 = function(arg0, arg1, arg2) {
    const ret2 = makeMutClosure(arg0, arg1, 3969, __wbg_adapter_30);
    return ret2;
  };
  exp.__wbindgen_closure_wrapper14219 = function(arg0, arg1, arg2) {
    const ret2 = makeMutClosure(arg0, arg1, 3987, __wbg_adapter_33);
    return ret2;
  };
  exp.__wbindgen_debug_string = function(arg0, arg1) {
    const ret2 = debugString(arg1);
    const ptr1 = passStringToWasm0(ret2, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len1 = WASM_VECTOR_LEN;
    getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
    getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
  };
  exp.__wbindgen_init_externref_table = function() {
    const table = wasm.__wbindgen_export_2;
    const offset = table.grow(4);
    table.set(0, void 0);
    table.set(offset + 0, void 0);
    table.set(offset + 1, null);
    table.set(offset + 2, true);
    table.set(offset + 3, false);
    ;
  };
  exp.__wbindgen_is_function = function(arg0) {
    const ret2 = typeof arg0 === "function";
    return ret2;
  };
  exp.__wbindgen_is_object = function(arg0) {
    const val = arg0;
    const ret2 = typeof val === "object" && val !== null;
    return ret2;
  };
  exp.__wbindgen_is_string = function(arg0) {
    const ret2 = typeof arg0 === "string";
    return ret2;
  };
  exp.__wbindgen_is_undefined = function(arg0) {
    const ret2 = arg0 === void 0;
    return ret2;
  };
  exp.__wbindgen_memory = function() {
    const ret2 = wasm.memory;
    return ret2;
  };
  exp.__wbindgen_number_new = function(arg0) {
    const ret2 = arg0;
    return ret2;
  };
  exp.__wbindgen_string_get = function(arg0, arg1) {
    const obj = arg1;
    const ret2 = typeof obj === "string" ? obj : void 0;
    var ptr1 = isLikeNone(ret2) ? 0 : passStringToWasm0(ret2, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    var len1 = WASM_VECTOR_LEN;
    getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
    getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
  };
  exp.__wbindgen_string_new = function(arg0, arg1) {
    const ret2 = getStringFromWasm0(arg0, arg1);
    return ret2;
  };
  exp.__wbindgen_throw = function(arg0, arg1) {
    throw new Error(getStringFromWasm0(arg0, arg1));
  };
  const instance = await WebAssembly.instantiate(wasmModule, imports);
  wasm = instance.exports;
  wasm.__wbindgen_start();
  return { init_client: exp.init_client, invoke: exp.invoke, invoke_sync: exp.invoke_sync, release_client: exp.release_client };
}

// src/sdk.ts
var SDK_BUILD = "0060001";
var TOKEN_RE = /^ops_[A-Za-z0-9_\-+/=]{16,8192}$/;
function decodeSdkError(err) {
  if (err && typeof err === "object" && !(err instanceof Error)) {
    const o = err;
    return { name: typeof o.name === "string" ? o.name : "", message: typeof o.message === "string" ? o.message : "" };
  }
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const o = JSON.parse(trimmed);
      return {
        name: typeof o.name === "string" ? o.name : "",
        message: typeof o.message === "string" ? o.message : ""
      };
    } catch {
    }
  }
  return { name: err instanceof Error ? err.name : "", message: raw };
}
function classifySdkError(err, trace) {
  if (err instanceof ModuleError) return err;
  const { name, message } = decodeSdkError(err);
  const n = name.toLowerCase();
  const m2 = message.toLowerCase();
  const last = trace?.requests.at(-1);
  const where = last ? ` (last request: ${last})` : "";
  if (trace?.fetchFailure === "gate") {
    return new ModuleError("FORBIDDEN", `The egress gate refused a 1Password request${where}.`);
  }
  if (trace?.fetchFailure === "network") {
    return new ModuleError("UNAVAILABLE", `1Password could not be reached${where}.`);
  }
  if (n.includes("ratelimit") || m2.includes("rate limit") || m2.includes("too many requests")) {
    return new ModuleError("RATE_LIMITED", "1Password rate limit reached. Try again later.");
  }
  if (m2.includes("mmp-e0") || m2.includes("not permitted in read access") || m2.includes("egress")) {
    return new ModuleError("FORBIDDEN", `The egress gate refused a 1Password request${where}.`);
  }
  if (m2.includes("internal server error") || m2.includes("service unavailable") || m2.includes("bad gateway") || m2.includes("gateway timeout") || m2.includes("timed out") || m2.includes("request timeout")) {
    return new ModuleError("UNAVAILABLE", `1Password is temporarily unavailable${where}.`);
  }
  if (n.includes("serviceaccounttoken") || n.includes("authexpired") || m2.includes("invalid service account token") || m2.includes("not authenticated") || m2.includes("unauthorized")) {
    return new ModuleError("UNAUTHORIZED", "Invalid, revoked or expired 1Password service account token.");
  }
  if (m2.includes("forbidden") || m2.includes("permission") || m2.includes("(403)") || m2.includes("status 403")) {
    return new ModuleError("FORBIDDEN", "The service account lacks permission for this vault or action.");
  }
  if (m2.includes("not found") || m2.includes("couldn't be found") || m2.includes("could not find") || m2.includes("no item matched")) {
    return new ModuleError("NOT_FOUND", "Requested 1Password vault, item or field was not found.");
  }
  if (m2.includes("conflict") || m2.includes("(409)")) {
    return new ModuleError("CONFLICT", "1Password item conflict; retry with the latest item state.");
  }
  return new ModuleError("UNAVAILABLE", `1Password is unavailable${where}.`);
}
function validateServiceAccountToken(raw) {
  const t = raw.trim();
  if (!TOKEN_RE.test(t)) {
    throw new ModuleError("UNAUTHORIZED", "The 1Password service account token is missing or malformed (expected ops_\u2026).");
  }
  return t;
}
async function withSdk(loadWasm, token, fn) {
  const serviceAccountToken = validateServiceAccountToken(token);
  const wasmModule = loadWasm();
  const trace = { requests: [] };
  const hostFetch = (req) => {
    try {
      if (trace.requests.length < 64) trace.requests.push(`${req.method} ${new URL(req.url).pathname}`);
    } catch {
    }
    return fetch(req).catch((e) => {
      const text = `${e?.name ?? ""} ${e?.message ?? e}`;
      trace.fetchFailure = /MMP-|FORBIDDEN|not permitted|not declared|refused/i.test(text) ? "gate" : "network";
      throw e;
    });
  };
  let core;
  try {
    core = await instantiateOpCore(wasmModule, hostFetch);
  } catch {
    throw new ModuleError("UNAVAILABLE", "1Password SDK core failed to load.");
  }
  let clientId;
  try {
    clientId = await core.init_client(
      JSON.stringify({
        serviceAccountToken,
        programmingLanguage: "JS",
        sdkVersion: SDK_BUILD,
        integrationName: "Memore",
        integrationVersion: "3",
        requestLibraryName: "Fetch API",
        requestLibraryVersion: "Fetch API",
        os: "linux",
        osVersion: "0.0.0",
        architecture: "wasm32"
      })
    );
  } catch (err) {
    throw classifySdkError(err, trace);
  }
  const id = Number.parseInt(String(clientId), 10);
  const sdk2 = {
    async call(name, parameters) {
      let raw;
      try {
        raw = await core.invoke(JSON.stringify({ invocation: { clientId: id, parameters: { name, parameters } } }));
      } catch (err) {
        throw classifySdkError(err, trace);
      }
      try {
        return raw === "" || raw === void 0 ? void 0 : JSON.parse(raw);
      } catch {
        throw new ModuleError("UNAVAILABLE", "1Password SDK returned an unreadable response.");
      }
    }
  };
  try {
    return await fn(sdk2);
  } finally {
    try {
      core.release_client(JSON.stringify(id));
    } catch {
    }
  }
}
var NATIVE_ID_RE = /^[A-Za-z0-9._-]{1,512}$/;
function validateNativeId(raw, fieldName) {
  const trimmed = raw.trim();
  if (!NATIVE_ID_RE.test(trimmed) || trimmed === "." || trimmed === "..") {
    throw new ModuleError("INVALID_INPUT", `Invalid ${fieldName} identifier.`);
  }
  return trimmed;
}
var SDK_TO_CANONICAL_CATEGORY = {
  Login: "LOGIN",
  SecureNote: "SECURE_NOTE",
  CreditCard: "CREDIT_CARD",
  CryptoWallet: "CRYPTO_WALLET",
  Identity: "IDENTITY",
  Password: "PASSWORD",
  Document: "DOCUMENT",
  ApiCredentials: "API_CREDENTIAL",
  BankAccount: "BANK_ACCOUNT",
  Database: "DATABASE",
  DriverLicense: "DRIVER_LICENSE",
  Email: "EMAIL_ACCOUNT",
  MedicalRecord: "MEDICAL_RECORD",
  Membership: "MEMBERSHIP",
  OutdoorLicense: "OUTDOOR_LICENSE",
  Passport: "PASSPORT",
  Rewards: "REWARD_PROGRAM",
  Router: "WIRELESS_ROUTER",
  Server: "SERVER",
  SshKey: "SSH_KEY",
  SocialSecurityNumber: "SOCIAL_SECURITY_NUMBER",
  SoftwareLicense: "SOFTWARE_LICENSE",
  Person: "PERSON",
  Unsupported: "UNSUPPORTED"
};
function canonicalCategory(sdkCat) {
  if (!sdkCat) return "UNSUPPORTED";
  if (Object.hasOwn(SDK_TO_CANONICAL_CATEGORY, sdkCat)) return SDK_TO_CANONICAL_CATEGORY[sdkCat];
  return sdkCat.toUpperCase().slice(0, 64);
}
var WRITE_CATEGORY = {
  login: "Login",
  password: "Password",
  "secure note": "SecureNote",
  "api credential": "ApiCredentials",
  "api credentials": "ApiCredentials",
  server: "Server",
  database: "Database",
  "software license": "SoftwareLicense",
  "wireless router": "Router",
  router: "Router",
  membership: "Membership",
  identity: "Identity",
  "bank account": "BankAccount",
  "credit card": "CreditCard",
  "email account": "Email"
};
function categoryForWrite(raw) {
  const key = raw.trim().toLowerCase().replace(/[-_]/g, " ").split(/\s+/).filter(Boolean).join(" ");
  if (key.includes("passkey")) {
    throw new ModuleError("UNSUPPORTED", "Passkey writes are not supported by this 1Password module.");
  }
  const hit = WRITE_CATEGORY[key];
  if (!hit) {
    throw new ModuleError(
      "INVALID_INPUT",
      "Unsupported 1Password item category; use login, password, secure_note, api_credential, server, database or similar."
    );
  }
  return hit;
}
var SDK_FIELD_KIND = {
  Text: "STRING",
  Concealed: "CONCEALED",
  Totp: "OTP",
  Url: "URL",
  Email: "EMAIL",
  Phone: "PHONE",
  CreditCardType: "CREDIT_CARD_TYPE",
  CreditCardNumber: "CREDIT_CARD_NUMBER",
  Reference: "REFERENCE",
  SshKey: "SSHKEY",
  Menu: "MENU",
  MonthYear: "MONTH_YEAR",
  Address: "ADDRESS",
  Date: "DATE",
  Unsupported: "UNSUPPORTED"
};
function canonicalFieldKind(sdkType) {
  if (!sdkType) return "STRING";
  if (Object.hasOwn(SDK_FIELD_KIND, sdkType)) return SDK_FIELD_KIND[sdkType];
  return sdkType.toUpperCase().slice(0, 64);
}
function isConcealedKind(kind) {
  return kind === "CONCEALED" || kind === "OTP" || kind === "SSHKEY" || kind === "CREDIT_CARD_NUMBER";
}
var WRITE_KIND = {
  text: "Text",
  string: "Text",
  notes: "Text",
  password: "Concealed",
  concealed: "Concealed",
  url: "Url",
  email: "Email",
  otp: "Totp",
  totp: "Totp",
  phone: "Phone"
};
function fieldTypeForWrite(kind, concealed) {
  if (kind) {
    const key = kind.trim().toLowerCase();
    if (key.includes("passkey")) {
      throw new ModuleError("UNSUPPORTED", "Passkey fields are not supported by this 1Password module.");
    }
    if (Object.hasOwn(WRITE_KIND, key)) return WRITE_KIND[key];
  }
  return concealed ? "Concealed" : "Text";
}
function mapVaults(raw) {
  if (!Array.isArray(raw)) throw new ModuleError("UNAVAILABLE", "1Password returned an unexpected vault list.");
  const out = [];
  for (const v of raw) {
    if (!v || typeof v.id !== "string" || !v.id.trim()) continue;
    const id = v.id.trim();
    out.push({ id, name: (typeof v.title === "string" && v.title.trim() ? v.title.trim() : id).slice(0, 200) });
  }
  return out;
}
function cleanUrls(websites2) {
  return (websites2 ?? []).map((w) => typeof w?.url === "string" ? w.url.trim() : "").filter((u) => u.length > 0).map((u) => u.slice(0, 500));
}
function cleanTags(tags) {
  return (tags ?? []).filter((t) => typeof t === "string" && t.trim().length > 0).map((t) => t.trim().slice(0, 64));
}
function mapItemSummary(o, fallbackVaultId) {
  if (!o || typeof o.id !== "string" || !o.id.trim()) return null;
  const state = (o.state ?? "").toLowerCase();
  if (state === "archived" || state === "deleted") return null;
  const urls = cleanUrls(o.websites);
  const tags = cleanTags(o.tags);
  return {
    id: o.id.trim(),
    vaultId: typeof o.vaultId === "string" && o.vaultId.trim() ? o.vaultId.trim() : fallbackVaultId,
    title: (typeof o.title === "string" ? o.title : "").slice(0, 200),
    category: canonicalCategory(o.category),
    ...urls.length > 0 ? { urls } : {},
    ...tags.length > 0 ? { tags } : {}
  };
}
function filterAndRankItems(items, query, limit) {
  const fq = query ? FoldedQuery.parse(query) : null;
  if (!fq) return { items: items.slice(0, limit), truncated: items.length > limit };
  const ranked = [];
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    let tier;
    if (fq.matchesText(item.title)) tier = fq.matchTier(item.title);
    else if (fq.matchesFields([item.title, item.category, ...item.tags ?? [], ...item.urls ?? []])) tier = 3;
    else continue;
    ranked.push({ tier, idx, item });
  }
  ranked.sort((a, b) => a.tier - b.tier || a.idx - b.idx);
  return { items: ranked.slice(0, limit).map((r) => r.item), truncated: ranked.length > limit };
}
function sectionLabels(sections) {
  const map = /* @__PURE__ */ new Map();
  for (const s of sections ?? []) {
    if (typeof s?.id === "string" && s.id) map.set(s.id, typeof s.title === "string" && s.title.trim() ? s.title.trim() : s.id);
  }
  return map;
}
function mapItemMetadata(item, fallbackVaultId) {
  if (!item || typeof item.id !== "string" || !item.id) {
    throw new ModuleError("UNAVAILABLE", "1Password item response is missing an id.");
  }
  const labels = sectionLabels(item.sections);
  const fields = [];
  let hasNotesField = false;
  (item.fields ?? []).forEach((f, idx) => {
    const id = (typeof f.id === "string" && f.id ? f.id : `field_${idx + 1}`).slice(0, 128);
    if (id === "notesPlain") hasNotesField = true;
    const kind = f.details?.type === "Otp" ? "OTP" : canonicalFieldKind(f.fieldType);
    fields.push({
      id,
      label: (typeof f.title === "string" && f.title.trim() ? f.title.trim() : id).slice(0, 200),
      section: f.sectionId ? (labels.get(f.sectionId) ?? f.sectionId).slice(0, 200) : null,
      kind,
      concealed: isConcealedKind(kind)
    });
  });
  if (!hasNotesField && typeof item.notes === "string" && item.notes.length > 0) {
    fields.push({ id: "notesPlain", label: "notesPlain", section: null, kind: "STRING", concealed: false });
  }
  const urls = cleanUrls(item.websites);
  const tags = cleanTags(item.tags);
  return {
    id: item.id,
    vaultId: typeof item.vaultId === "string" && item.vaultId ? item.vaultId : fallbackVaultId,
    title: (typeof item.title === "string" ? item.title : "").slice(0, 200),
    category: canonicalCategory(item.category),
    fields,
    ...urls.length > 0 ? { urls } : {},
    ...tags.length > 0 ? { tags } : {}
  };
}
function purposeOf(f) {
  if (f.sectionId) return void 0;
  if (f.id === "username") return "username";
  if (f.id === "password") return "password";
  if (f.id === "notesPlain") return "notes";
  return void 0;
}
function selectRevealedField(item, wantedField, wantedSection) {
  const labels = sectionLabels(item.sections);
  const wanted = wantedField.trim();
  const wantedLower = wanted.toLowerCase();
  const sec = wantedSection?.trim() || void 0;
  const secLower = sec?.toLowerCase();
  const candidates = (item.fields ?? []).map((f, idx) => ({
    id: typeof f.id === "string" && f.id ? f.id : `field_${idx + 1}`,
    label: typeof f.title === "string" && f.title.trim() ? f.title.trim() : f.id,
    purpose: purposeOf(f),
    sectionId: f.sectionId,
    sectionLabel: f.sectionId ? labels.get(f.sectionId) ?? f.sectionId : void 0,
    value: typeof f.value === "string" ? f.value : ""
  }));
  if (!candidates.some((c) => c.id === "notesPlain") && typeof item.notes === "string" && item.notes.length > 0) {
    candidates.push({
      id: "notesPlain",
      label: "notesPlain",
      purpose: "notes",
      sectionId: void 0,
      sectionLabel: void 0,
      value: item.notes
    });
  }
  const scoped = sec ? candidates.filter((c) => c.sectionId === sec || (c.sectionLabel ?? "").toLowerCase() === secLower) : candidates;
  const byId = scoped.filter((c) => c.id === wanted);
  if (byId.length > 1) throw new ModuleError("CONFLICT", "Multiple fields match that id; specify section as well.");
  let matched = byId[0];
  if (!matched) {
    const byLabel = scoped.filter(
      (c) => (c.label ?? "").toLowerCase() === wantedLower || c.purpose !== void 0 && c.purpose === wantedLower
    );
    if (byLabel.length === 0) throw new ModuleError("NOT_FOUND", "Requested field was not found on this item.");
    if (byLabel.length > 1) {
      throw new ModuleError("CONFLICT", "Multiple fields share that label; specify field id or section.");
    }
    matched = byLabel[0];
  }
  return { field: (matched.label || wanted).slice(0, 200), value: matched.value.slice(0, 1e4) };
}
function extractOtp(item, wantedField, nowMs = Date.now()) {
  const wanted = wantedField?.trim().toLowerCase();
  const otpFields = (item.fields ?? []).filter((f) => f.details?.type === "Otp" || f.fieldType === "Totp");
  const scoped = wanted ? otpFields.filter((f) => f.id === wantedField?.trim() || (f.title ?? "").toLowerCase() === wanted) : otpFields;
  if (scoped.length > 1 && wanted) throw new ModuleError("CONFLICT", "Multiple one-time password fields match.");
  for (const f of scoped) {
    const code = f.details?.type === "Otp" ? f.details.content?.code?.trim() : void 0;
    if (code) {
      const expires = (Math.floor(nowMs / 3e4) + 1) * 3e4;
      return { code, expiresAt: new Date(expires).toISOString().replace(/\.\d{3}Z$/, "Z") };
    }
  }
  throw new ModuleError("NOT_FOUND", "No one-time password is available for this item.");
}
var LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
var DIGITS = "0123456789";
var SYMBOLS = "!@#$%^&*()-_=+[]{}|;:,.<>?";
function randomIndex(maxExclusive) {
  const limit = Math.floor(4294967296 / maxExclusive) * maxExclusive;
  const buf = new Uint32Array(1);
  for (; ; ) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % maxExclusive;
  }
}
function generateRandomPassword(opts) {
  const length = Math.min(128, Math.max(8, opts.length ?? 24));
  const sets = opts.symbols !== false ? [LETTERS, DIGITS, SYMBOLS] : [LETTERS, DIGITS];
  const alphabet = sets.join("");
  const chars = [];
  for (const s of sets) chars.push(s[randomIndex(s.length)]);
  while (chars.length < length) chars.push(alphabet[randomIndex(alphabet.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}
function ensureSection(sections, wanted) {
  const lower = wanted.toLowerCase();
  const hit = sections.find((s) => s.id === wanted || (s.title ?? "").toLowerCase() === lower);
  if (hit) return hit.id;
  const id = `section_${sections.length + 1}`;
  sections.push({ id, title: wanted });
  return id;
}
function websites(urls) {
  return urls.map((url, i) => ({ url, label: i === 0 ? "website" : `website ${i + 1}`, autofillBehavior: "AnywhereOnWebsite" }));
}
function hasPasskeyOrUnsupportedField(item) {
  if ((item.category ?? "").toLowerCase().includes("passkey")) return true;
  return (item.fields ?? []).some((f) => {
    const t = (f.fieldType ?? "").toLowerCase();
    return t === "unsupported" || t === "passkey";
  });
}
function applyWrite(base, patch) {
  const next = {
    ...base,
    fields: (base.fields ?? []).map((f) => ({ ...f })),
    sections: (base.sections ?? []).map((s) => ({ ...s })),
    tags: [...base.tags ?? []],
    websites: (base.websites ?? []).map((w) => ({ ...w })),
    notes: base.notes ?? ""
  };
  let seq = next.fields.length;
  const upsert = (fw, fixedId) => {
    const secName = fw.section?.trim() || void 0;
    const secId = secName ? ensureSection(next.sections, secName) : void 0;
    const labelLower = fw.label.trim().toLowerCase();
    const idx = next.fields.findIndex((ef) => {
      if ((ef.sectionId || void 0) !== secId) return false;
      if (fixedId && ef.id === fixedId) return true;
      if (fw.id && ef.id === fw.id) return true;
      return ef.id === fw.label.trim() || (ef.title ?? "").toLowerCase() === labelLower;
    });
    const typeChange = fw.kind !== void 0 || fw.concealed !== void 0;
    if (idx >= 0) {
      const prev = next.fields[idx];
      next.fields[idx] = { ...prev, value: fw.value, ...typeChange ? { fieldType: fieldTypeForWrite(fw.kind, fw.concealed) } : {} };
      return;
    }
    const field = {
      id: fixedId ?? (fw.id?.trim() || `field_${++seq}`),
      title: fw.label.trim(),
      fieldType: fieldTypeForWrite(fw.kind, fw.concealed),
      value: fw.value
    };
    if (secId) field.sectionId = secId;
    next.fields.push(field);
  };
  if (patch.title !== void 0) next.title = patch.title.trim();
  if (patch.category !== void 0) next.category = categoryForWrite(patch.category);
  if (patch.username !== void 0) upsert({ label: "username", value: patch.username, kind: "text" }, "username");
  const pw = patch.generatedPassword ?? patch.password;
  if (pw !== void 0) upsert({ label: "password", value: pw, kind: "concealed" }, "password");
  if (patch.notes !== void 0) next.notes = patch.notes;
  for (const fw of patch.fields ?? []) {
    const lower = fw.label.trim().toLowerCase();
    if (!fw.section && (lower === "notes" || lower === "notesplain" || fw.id === "notesPlain")) {
      next.notes = fw.value;
      continue;
    }
    upsert(fw);
  }
  if (patch.urls !== void 0) next.websites = websites(patch.urls);
  if (patch.tags !== void 0) next.tags = [...patch.tags];
  return next;
}
function buildCreateParams(vaultId, input) {
  const empty = {
    id: "",
    title: input.title.trim(),
    category: categoryForWrite(input.category),
    vaultId,
    fields: [],
    sections: [],
    notes: "",
    tags: [],
    websites: []
  };
  const built = applyWrite(empty, { ...input, title: void 0, category: void 0 });
  return {
    category: built.category,
    vaultId,
    title: built.title,
    fields: built.fields,
    ...built.sections.length > 0 ? { sections: built.sections } : {},
    ...built.notes ? { notes: built.notes } : {},
    ...built.tags.length > 0 ? { tags: built.tags } : {},
    ...built.websites.length > 0 ? { websites: built.websites } : {}
  };
}
function patchItem(existing, patch) {
  if (hasPasskeyOrUnsupportedField(existing)) {
    throw new ModuleError("CONFLICT", "Cannot update an item containing a passkey or unsupported field.");
  }
  return applyWrite(existing, patch);
}

// module.ts
var READ_POSTS = ["POST /api/v3/auth/start", "POST /api/v2/auth", "POST /api/v2/auth/confirm-key", "POST /api/v2/auth/complete"];
var m = defineModule({
  id: "1password",
  version: "3.2.0",
  api: 1,
  name: "1Password",
  summary: "1Password via a service account (official SDK core): metadata reads (values stripped), single-field reveal/OTP, create, update, archive.",
  license: "Apache-2.0",
  scopeKinds: ["person"],
  provides: {
    "vault@1": {
      ops: ["vaults", "items", "item", "create", "update", "archive", "reveal", "otp"],
      features: ["generate_password", "sections", "tags"]
    }
  },
  secrets: {
    token: {
      label: "1Password service account token (ops_\u2026)",
      kind: "password",
      exposed: true
    }
  },
  egress: [
    { host: "*.1password.com", reads: READ_POSTS },
    { host: "*.1password.eu", reads: READ_POSTS },
    { host: "*.1password.ca", reads: READ_POSTS }
  ],
  hooks: ["verify"],
  form: {
    "auth": {
      "method": "credentials"
    },
    "fields": {
      "token": {
        "type": "password",
        "label": {
          "en": "Service account token",
          "ru": "\u0422\u043E\u043A\u0435\u043D \u0441\u0435\u0440\u0432\u0438\u0441\u043D\u043E\u0433\u043E \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0430",
          "de": "Token des Dienstkontos"
        },
        "placeholder": "ops_\u2026",
        "help": {
          "en": "Create a service account in 1Password (Developer \u2192 Service Accounts) with read access to the vaults you want, then paste its token.",
          "ru": "\u0421\u043E\u0437\u0434\u0430\u0439\u0442\u0435 \u0441\u0435\u0440\u0432\u0438\u0441\u043D\u044B\u0439 \u0430\u043A\u043A\u0430\u0443\u043D\u0442 \u0432 1Password (Developer \u2192 Service Accounts) \u0441 \u0434\u043E\u0441\u0442\u0443\u043F\u043E\u043C \u043A \u043D\u0443\u0436\u043D\u044B\u043C \u0441\u0435\u0439\u0444\u0430\u043C \u0438 \u0432\u0441\u0442\u0430\u0432\u044C\u0442\u0435 \u0435\u0433\u043E \u0442\u043E\u043A\u0435\u043D.",
          "de": "Erstellen Sie in 1Password ein Dienstkonto (Developer \u2192 Service Accounts) mit Zugriff auf die gew\xFCnschten Tresore und f\xFCgen Sie dessen Token ein."
        },
        "link": "https://developer.1password.com/docs/service-accounts/get-started/"
      }
    }
  }
});
function sdk(ctx, fn) {
  return withSdk(() => ctx.wasm("core.wasm"), ctx.secret("token"), fn);
}
async function getItem(s, vaultId, itemId) {
  const item = await s.call("ItemsGet", { vault_id: vaultId, item_id: itemId });
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw new ModuleError("UNAVAILABLE", "1Password returned an unexpected item payload.");
  }
  return item;
}
var module_default = m.implement({
  ops: {
    "vault@1": {
      async vaults(_input, ctx) {
        return sdk(ctx, async (s) => ({ vaults: mapVaults(await s.call("VaultsList", {})) }));
      },
      async items(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, "vaultId");
        return sdk(ctx, async (s) => {
          const raw = await s.call("ItemsList", {
            vault_id: vaultId,
            filters: [{ type: "ByState", content: { active: true, archived: false } }]
          });
          if (!Array.isArray(raw)) throw new ModuleError("UNAVAILABLE", "1Password returned an unexpected item list.");
          const summaries = [];
          for (const o of raw) {
            const mapped = mapItemSummary(o, vaultId);
            if (mapped) summaries.push(mapped);
          }
          return filterAndRankItems(summaries, input.query, input.limit);
        });
      },
      async item(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, "vaultId");
        const itemId = validateNativeId(input.itemId, "itemId");
        return sdk(ctx, async (s) => mapItemMetadata(await getItem(s, vaultId, itemId), vaultId));
      },
      async create(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, "vaultId");
        const params = buildCreateParams(vaultId, {
          ...input,
          generatedPassword: input.generatePassword ? generateRandomPassword(input.generatePassword) : void 0
        });
        return sdk(ctx, async (s) => {
          const created = await s.call("ItemsCreate", { params });
          if (!created || typeof created.id !== "string" || !created.id) {
            throw new ModuleError("UNAVAILABLE", "1Password did not return an id for the created item.");
          }
          return { id: created.id, vaultId: created.vaultId || vaultId };
        });
      },
      async update(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, "vaultId");
        const itemId = validateNativeId(input.itemId, "itemId");
        const { vaultId: _v, itemId: _i, generatePassword, ...changes } = input;
        if (Object.values(changes).every((v) => v === void 0) && generatePassword === void 0) {
          throw new ModuleError(
            "INVALID_INPUT",
            "Provide at least one change: title, category, username, password, generatePassword, notes, fields, urls, or tags."
          );
        }
        const generatedPassword = generatePassword ? generateRandomPassword(generatePassword) : void 0;
        return sdk(ctx, async (s) => {
          const existing = await getItem(s, vaultId, itemId);
          const updated = await s.call("ItemsPut", { item: patchItem(existing, { ...changes, generatedPassword }) });
          return { id: updated?.id || itemId, vaultId: updated?.vaultId || vaultId };
        });
      },
      async archive(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, "vaultId");
        const itemId = validateNativeId(input.itemId, "itemId");
        return sdk(ctx, async (s) => {
          await s.call("ItemsArchive", { vault_id: vaultId, item_id: itemId });
          return { archived: true };
        });
      },
      async reveal(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, "vaultId");
        const itemId = validateNativeId(input.itemId, "itemId");
        return sdk(ctx, async (s) => selectRevealedField(await getItem(s, vaultId, itemId), input.field, input.section));
      },
      async otp(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, "vaultId");
        const itemId = validateNativeId(input.itemId, "itemId");
        return sdk(ctx, async (s) => extractOtp(await getItem(s, vaultId, itemId), input.field));
      }
    }
  },
  hooks: {
    async verify(_input, ctx) {
      await sdk(ctx, async (s) => mapVaults(await s.call("VaultsList", {})));
    }
  }
});
export {
  module_default as default
};
