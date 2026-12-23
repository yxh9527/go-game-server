// elec 共享层报文记录器（仅开发注入）。
//
// 由 shared/hall-assets.ts 的 elecDevPatch 在非 jsc（本地 dev 服务）时注入，
// 生产 jsc 包不会请求这个文件。
//
// 记录方式：不碰任何游戏代码，只包 protobufjs 的 Type 编解码：
//   - Type.prototype.encode/decode（还没 setup 的类型走这里）；
//   - Type.prototype.setup（setup 会把生成的编解码写成实例自有属性，必须再包一层）。
// elec 的请求响应与 ws 推送最终都走同一套 protobuf 运行时，所以这一个包装点覆盖全部接口。
// 记录下来的消息体就是 protobufjs toObject 的 proto JSON（int64 -> string，
// enum -> 名字，bytes -> base64，省略默认值）。
//
// 控制台 API：
//   __ELEE_REC.json()      当前记录（对象）
//   __ELEE_REC.download()  下载 elec-messages-<gid>-<时间>.json
//   __ELEE_REC.clear()     清空
//   __ELEE_REC.pause()     暂停记录 / __ELEE_REC.resume() 恢复
//   __ELEE_REC.types()     已识别到的消息类型及字段名（排查用）
// 右下角小按钮或 Ctrl+Alt+M 可直接下载。
(function () {
  "use strict";
  // 热替换：页面里已经有旧实例时不再直接返回，而是把旧实例的状态接过来继续用。
  // 旧实例的挂钩还挂在原型上，事件会同时喂给旧实例（随后被丢弃），不影响这里。
  var previous = window.__ELEE_REC || null;
  var carry = null;
  if (previous && typeof previous.handover === "function") {
    carry = safe(function () { return previous.handover(); }, null);
  }
  if (previous && !carry) {
    // 旧版本还没有 handover：至少把已经收到的历史带过来。
    carry = safe(function () {
      return { store: previous.harvestStore().groups.reduce(function (acc, g) { acc[String(g.tid)] = g; return acc; }, {}) };
    }, null);
  }

  // 每次求值一个唯一令牌：热替换时新副本能重新挂钩，旧副本的记录立刻失效
  // （旧包装函数还留在原型链上，但 record() 会看到令牌已经不是自己）。
  var INSTANCE_TOKEN = "elec-" + Date.now() + "-" + Math.floor(Math.random() * 1e9);
  var MAX_MESSAGES = 5000;
  var MAX_JSON_CHARS = 200 * 1024;
  var SCAN_FAST_MS = 500;
  var SCAN_FAST_TILL = 60000;
  var SCAN_SLOW_MS = 3000;
  var CONTEXT_TTL_MS = 5000;
  var MERGE_WINDOW_MS = 300;

  var state = {
    messages: [],
    types: {},
    paused: false,
    seq: 0,
    ctx: null,
    connectedAt: new Date().toISOString(),
    patchedProtos: 0,
    scans: 0,
    lastScanError: null,
  };

  function now() {
    return Date.now();
  }

  function clipText(text) {
    return text.length > MAX_JSON_CHARS ? text.slice(0, MAX_JSON_CHARS) + '..."' : text;
  }

  function safe(fn, fallback) {
    try {
      return fn();
    } catch (e) {
      return fallback;
    }
  }

  function gameId() {
    return safe(function () {
      var m = /\/(\d+)\/index\.html/.exec(location.pathname);
      return m ? m[1] : (new URLSearchParams(location.search).get("gid") || "unknown");
    }, "unknown");
  }

  var recorderConfig = safe(function () { return window.__ELEE_REC_CONFIG || {}; }, {});
  var pickConfig = recorderConfig.pick || null;
  var requestTimeoutMs = Number(recorderConfig.requestTimeoutMs) || 0;

  // 传输层上下文：这条 proto 消息是在哪个地址、哪种通道上产生的。
  // 请求侧在 open 时就登记（encode 发生在 open 和 send 之间），响应侧在 load 里登记
  // （监听器在 open 时注册，早于游戏自己的回调）。不主动清除，靠 TTL 过期。
  function setContext(source, url) {
    state.ctx = { source: source, url: String(url || ""), at: now() };
  }

  function currentContext() {
    var ctx = state.ctx;
    if (!ctx) return { source: "proto", url: "" };
    if (now() - ctx.at > CONTEXT_TTL_MS) return { source: "proto", url: "" };
    return ctx;
  }

  function keyCount(json) {
    return safe(function () {
      return json && typeof json === "object" ? Object.keys(json).length : 0;
    }, 0);
  }

  // 框架对同一段字节会按信封 -> 消息体 -> 子模型链式解几次，产生多条同长度记录。
  // 这里把同一通道、同一地址、同长度、短时间内的连续记录合成一条：
  // json 保留字段最多的那份，types 记下参与过的所有类型。
  function pushMessage(dir, type, json, length) {
    if (state.paused) return;
    var ctx = currentContext();
    var at = now();
    var size = typeof length === "number" ? length : null;
    var last = state.messages[state.messages.length - 1];
    var mergeable =
      last &&
      last.dir === dir &&
      last.source === ctx.source &&
      last.url === ctx.url &&
      last.length === size &&
      at - last.atMs <= MERGE_WINDOW_MS;
    if (mergeable) {
      last.atMs = at;
      if (last.types.indexOf(type) === -1) last.types.push(type);
      if (keyCount(json) > keyCount(last.json)) {
        last.json = json;
        last.type = type;
      }
      return;
    }
    state.seq += 1;
    state.messages.push({
      seq: state.seq,
      ts: new Date().toISOString(),
      atMs: at,
      dir: dir,
      type: type,
      types: [type],
      source: ctx.source,
      url: ctx.url,
      length: size,
      json: json,
    });
    if (state.messages.length > MAX_MESSAGES) state.messages.splice(0, state.messages.length - MAX_MESSAGES);
  }

  // 请求体的 encode 早于 xhr.open/send，记录时还不知道地址。send 发生时用长度和时间
  // 找到那条记录，返回它，等响应回来再用浏览器解析出的真实地址改写（dev 补丁会把
  // api.<origin> 改成线上域名，游戏代码传进来的那串不是最终地址）。
  function attributePendingRequest(source, url, length) {
    var size = typeof length === "number" ? length : null;
    var at = now();
    for (var i = state.messages.length - 1; i >= 0 && i >= state.messages.length - 8; i -= 1) {
      var message = state.messages[i];
      if (message.dir !== "send" || message.source !== "proto") continue;
      if (at - message.atMs > 2000) return null;
      // wire 比 protobuf 明文多一个 marker 字节，长度只做近似匹配。
      if (message.length !== null && size !== null && Math.abs(message.length - size) > 2) continue;
      message.source = source;
      message.url = String(url || "");
      return message;
    }
    return null;
  }


  function fieldSignature(type) {
    return safe(function () {
      var fields = type.fields || {};
      return Object.keys(fields)
        .map(function (name) {
          return name + ":" + fields[name].id;
        })
        .sort()
        .join(",");
    }, "");
  }

  function typeLabel(type) {
    if (!type) return "unknown";
    var name = safe(function () {
      var ctor = type.ctor;
      return (ctor && (ctor.registryKey || ctor.name)) || type.name || type.fullName || "";
    }, "");
    if (name && name !== "__root__" && name !== ".__root__") return name;
    var signature = fieldSignature(type);
    if (!signature) return "root";
    // 这个名字构建里 Type.name / fullName 一律是 __root__（消息名只活在装饰器里，运行时被擦掉），
    // 而存放 APIEncryptor 的模块命名空间是冻结的，包不到它的编解码入口。所以用字段签名做稳定标识；
    // 签名 -> 字段表在导出的 types 里，读文件时能对上具体消息。
    var hash = 2166136261;
    for (var i = 0; i < signature.length; i += 1) {
      hash ^= signature.charCodeAt(i);
      hash = (hash * 16777619) >>> 0;
    }
    return "root#" + hash.toString(16).padStart(8, "0");
  }

  function rememberType(type, label) {
    if (!type || state.types[label]) return;
    state.types[label] = safe(function () {
      var fields = type.fields || {};
      var out = {};
      Object.keys(fields).forEach(function (name) {
        out[name] = fields[name].id;
      });
      return out;
    }, {});
  }

  // protobufjs 的消息对象 -> proto JSON
  function toJson(type, message) {
    var value = safe(function () {
      return type.toObject(message, {
        longs: String,
        enums: String,
        bytes: String,
        defaults: false,
        arrays: false,
        objects: false,
        json: true,
      });
    }, null);
    if (value === null || value === undefined) {
      value = safe(function () {
        return JSON.parse(JSON.stringify(message || {}));
      }, { __unserializable: true });
    }
    return value;
  }

  function isActive() {
    return window.__ELEE_REC_TOKEN === INSTANCE_TOKEN;
  }

  function record(type, dir, message, length) {
    // 被热替换掉的旧副本不再记录，避免同一份报文进两次。
    if (!isActive()) return;
    // autospin 自己编解码的消息由 pushSynthetic 单独记一次，这里不重复。
    if (spinEncoding) return;
    safe(function () {
      var label = typeLabel(type);
      rememberType(type, label);
      var json = toJson(type, message);
      noteSpin(type, dir, json);
      // 游戏自己那一把（source = xhr）的响应也可能带 err：一样要显示错误码并停挂机。
      if (dir === "recv" && json && json.err) noteProtocolError(json.err, "xhr");
      pushMessage(dir, label, json, length);
    });
  }

  // 协议错误统一入口：面板显示错误码，正在挂机就立刻停。
  function noteProtocolError(serverErr, source) {
    var code = serverErrCode(serverErr);
    safe(function () {
      spin.lastErrorCode = code;
      spin.lastError = code + " · " + (serverErr && serverErr.msg ? String(serverErr.msg) : JSON.stringify(serverErr));
      spin.errors.push({ at: new Date().toISOString(), protocol: true, code: code, message: spin.lastError, source: source });
      if (spin.running) {
        spin.stop = true;
        spin.stopReason = "协议错误 " + code;
      }
      renderError("协议错误 " + code + " · " + (serverErr && serverErr.msg ? String(serverErr.msg) : JSON.stringify(serverErr)));
      if (typeof console !== "undefined" && console.error) {
        console.error("[ELEE] 协议错误 " + code + " (" + source + "): " + JSON.stringify(serverErr));
      }
    });
  }

  // 嵌套消息在父消息的 encode/decode 内部被调用；只在最外层记一条，
  // 否则一条报文会附带它所有子消息的重复内容。
  var nesting = 0;

  function wrapEncode(type, encode) {
    return function (message) {
      if (nesting > 0) return encode.apply(this, arguments);
      nesting += 1;
      try {
        var result = encode.apply(this, arguments);
        var owner = type || this;
        record(owner, "send", message, result && result.len);
        noteSpinPlain(owner, result);
        return result;
      } finally {
        nesting -= 1;
      }
    };
  }

  function wrapDecode(type, decode) {
    return function (reader, length) {
      if (nesting > 0) return decode.apply(this, arguments);
      var start = safe(function () {
        return typeof reader.pos === "number" ? reader.pos : null;
      }, null);
      nesting += 1;
      try {
        var message = decode.apply(this, arguments);
        var used = safe(function () {
          if (start !== null && typeof reader.pos === "number") return reader.pos - start;
          if (typeof length === "number") return length;
          if (reader && typeof reader.byteLength === "number") return reader.byteLength;
          return null;
        }, null);
        record(type || this, "recv", message, used);
        return message;
      } finally {
        nesting -= 1;
      }
    };
  }

  // protobufjs 的 setup() 会把生成的 encode/decode 写成 Type 实例的自有属性，
  // 所以只包原型方法会漏掉所有已经 setup 过的类型。这里包 setup：原方法跑完就重包实例方法；
  // 重复 setup 会重新生成实例方法并覆盖包装，因此每次 setup 之后都无条件重包。
  // 记住所有 setup 过的类型：冷启动时没人转过，也要能认出 Spin 的请求/响应类型。
  // 判据是字段名，不是签名 hash —— hash 随构建变，字段名不变。
  function rememberShape(type) {
    if (!type || !type.fields) return;
    var names = Object.keys(type.fields);
    var has = function (name) {
      return names.indexOf(name) !== -1;
    };
    if (has("atk") && has("cs") && has("id") && !has("sid")) {
      // 67 的普通 Spin 和选择请求共用同一个消息类型（schema 里始终带 ps 字段），
      // 这时类型本身分不出两者，统一记成 reqType，真正发送时再看 payload 是否带选择字段。
      var pickInType = pickConfig && !pickConfig.sameRequestType && has(pickConfig.requestField || "pft");
      if (pickInType) {
        if (!spin.bonusReqType) spin.bonusReqType = type;
      } else if (!spin.reqType) {
        spin.reqType = type;
      }
    }
    if (has("sid") && has("psid")) {
      if (!spin.resType) spin.resType = type;
    }
  }

  // 热替换时旧实例只把 Type 对象交给了我们；顺着 protobufjs 的 parent/nested 树
  // 还能找到同一 root 下的其他消息（84 的 Spin/Bonus 选择请求就是这样认出来的）。
  function scanTypeTree(type) {
    if (!type) return;
    var seen = typeof WeakSet === "function" ? new WeakSet() : null;
    function visit(node, depth) {
      if (!node || (typeof node !== "object" && typeof node !== "function")) return;
      if (seen) {
        if (seen.has(node)) return;
        seen.add(node);
      }
      if (depth > 5) return;
      if (node.fields) rememberShape(node);
      safe(function () {
        if (node.parent) visit(node.parent, depth + 1);
      });
      safe(function () {
        var nested = node.nestedArray;
        if (nested && nested.forEach) {
          nested.forEach(function (child) { visit(child, depth + 1); });
        } else if (node.nested && typeof node.nested === "object") {
          Object.keys(node.nested).forEach(function (key) { visit(node.nested[key], depth + 1); });
        }
      });
    }
    visit(type, 0);
  }

  function wrapInstance(type) {
    if (!type || !isActive()) return;
    safe(function () {
      rememberShape(type);
      if (typeof type.encode === "function") type.encode = wrapEncode(type, type.encode);
      if (typeof type.decode === "function") type.decode = wrapDecode(type, type.decode);
      Object.defineProperty(type, "__elecWrapped", { value: true, enumerable: false, configurable: true });
    });
  }

  function patchTypeProto(proto) {
    if (!proto || proto.__elecRecorderToken === INSTANCE_TOKEN) return false;
    if (typeof proto.encode !== "function" || typeof proto.decode !== "function") return false;
    Object.defineProperty(proto, "__elecRecorderToken", { value: INSTANCE_TOKEN, enumerable: false, configurable: true });

    // 原型方法是 stub，内部会调用 this.setup()；setup 完成后实例方法已被 wrapInstance 包装
    // 并记录过，这里不能重复记。
    var protoEncode = proto.encode;
    var protoDecode = proto.decode;
    proto.encode = function (message) {
      var had = !!this.__elecWrapped;
      var result = protoEncode.apply(this, arguments);
      if (!had && !this.__elecWrapped) {
        record(this, "send", message, result && result.len);
        // 未 setup 的类型走这条 stub 路径，protobuf 明文字节也要留底给 P4 标定。
        noteSpinPlain(this, result);
      }
      return result;
    };
    proto.decode = function (reader, length) {
      var had = !!this.__elecWrapped;
      var start = safe(function () {
        return typeof reader.pos === "number" ? reader.pos : null;
      }, null);
      var message = protoDecode.apply(this, arguments);
      if (!had && !this.__elecWrapped) {
        record(this, "recv", message, safe(function () {
          if (start !== null && typeof reader.pos === "number") return reader.pos - start;
          return typeof length === "number" ? length : null;
        }, null));
      }
      return message;
    };

    if (typeof proto.setup === "function") {
      var originalSetup = proto.setup;
      proto.setup = function () {
        var result = originalSetup.apply(this, arguments);
        wrapInstance(this);
        return result;
      };
    }
    return true;
  }

  function looksLikeProtobuf(value) {
    return safe(function () {
      return !!(value.Type && value.Type.prototype && value.Reader && value.Writer);
    }, false);
  }

  // 在模块图里找 protobuf 运行时。elec 的共享 chunk 与游戏 bundle 各带一份拷贝，
  // 所以按对象特征扫描而不是按固定模块名。obfuscated chunk 里有会抛异常的 getter，
  // 因此每一次属性访问都单独兜住，否则一个模块就能让整轮扫描提前结束。
  function scanModules() {
    var visited = new WeakSet();
    var patched = 0;
    function walk(value, depth) {
      try {
        if (!value || (typeof value !== "object" && typeof value !== "function")) return;
        if (visited.has(value)) return;
        visited.add(value);
        if (looksLikeProtobuf(value)) {
          if (patchTypeProto(value.Type.prototype)) patched += 1;
          // 已 setup 过的类型不会再走 wrapInstance，这里补登一次。
          try {
            var roots = value.roots || {};
            Object.keys(roots).forEach(function (root) {
              var found = roots[root];
              if (found && found.nestedArray) {
                found.nestedArray.forEach(function (nested) {
                  if (nested && nested.fields) rememberShape(nested);
                });
              }
            });
          } catch (e) {}
          return;
        }
        if (depth >= 3) return;
        var keys = Object.keys(value);
        for (var i = 0; i < keys.length; i += 1) {
          var child;
          try {
            child = value[keys[i]];
          } catch (e) {
            continue;
          }
          walk(child, depth + 1);
        }
      } catch (e) {
        // 单个模块/属性出错不影响其余模块。
      }
    }
    state.scans += 1;
    try {
      if (window.System && typeof window.System.entries === "function") {
        for (var entry of window.System.entries()) walk(entry[1], 0);
      }
    } catch (e) {
      state.lastScanError = "entries: " + String(e);
    }
    safe(function () {
      walk(window.modules, 0);
    });
    if (patched) state.patchedProtos += patched;
    return patched;
  }

  function hookXhr() {
    var proto = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
    if (!proto || proto.__elecRecorderToken === INSTANCE_TOKEN) return;
    Object.defineProperty(proto, "__elecRecorderToken", { value: INSTANCE_TOKEN, enumerable: false, configurable: true });
    var originalOpen = proto.open;
    var originalSend = proto.send;

    // 记下游戏自己的请求头：Spin 带 Authorization: Bearer <jwt>，
    // 没有它服务端直接 401。这个头只能从真实流量里学，不能拼。
    var originalSetHeader = proto.setRequestHeader;
    proto.setRequestHeader = function (name, value) {
      var xhr = this;
      safe(function () {
        if (!/\/game-api\//.test(String(xhr.__elecUrl || ""))) return;
        var headers = xhr.__elecHeaders || (xhr.__elecHeaders = {});
        headers[String(name)] = String(value);
        spin.headers = headers;
      });
      return originalSetHeader.apply(this, arguments);
    };

    proto.open = function (method, url) {
      var xhr = this;
      safe(function () {
        xhr.__elecUrl = String(url);
        // 先记地址：encode 发生在 open 之前时也能识别 Spin / Spin/Bonus 的真实 URL。
        noteGameApi(xhr.__elecUrl);
        // 请求体的 encode 发生在 open 与 send 之间，所以这里就登记上下文。
        setContext("xhr", xhr.__elecUrl);
        xhr.addEventListener("load", function () {
          // responseURL 是浏览器实际解析后的地址：dev 补丁会把 api.<origin> 改写成线上域名，
          // 游戏代码传进来的那串不是最终地址。
          var actual = safe(function () {
            return xhr.responseURL || xhr.__elecUrl;
          }, xhr.__elecUrl);
          safe(function () {
            if (xhr.__elecSend) xhr.__elecSend.url = actual;
          });
          // 响应字节留一份：明文字节没抓到时，靠它能反解出 P4 的插入位置。
          noteRespWire(actual, xhr.response, xhr.responseType);
          setContext("xhr", actual);
          safe(function () {
            var data = null;
            if (xhr.responseType === "json") data = xhr.response;
            else if (!xhr.responseType || xhr.responseType === "text") {
              var text = xhr.responseText;
              if (text && text.charAt(0) === "{") data = JSON.parse(text);
            }
            if (data) noteSpinJsonResponse(actual, data);
          });
        });
      });
      return originalOpen.apply(this, arguments);
    };

    proto.send = function (body) {
      var xhr = this;
      safe(function () {
        var size = body ? (body.byteLength || body.length || 0) : 0;
        xhr.__elecSend = attributePendingRequest("xhr", xhr.__elecUrl, size);
        setContext("xhr", xhr.__elecUrl);
        // 历史抓取靠这一份真实请求的表单做模板。
        if (typeof body === "string") {
          noteHistoryCall(xhr.__elecUrl, body);
          noteSpinForm(xhr.__elecUrl, body);
        }
        // 二进制体留一份：用来标定 P4 的插入位置。bytesOf 里判类型，这里不要先筛。
        if (body) noteSpinWire(xhr.__elecUrl, body);
      });
      return originalSend.apply(this, arguments);
    };
  }

  function hookFetch() {
    var originalFetch = window.fetch;
    if (typeof originalFetch !== "function" || originalFetch.__elecRecorderToken === INSTANCE_TOKEN) return;
    var wrapped = function (input, init) {
      var internal = internalFetchDepth > 0;
      var url = safe(function () {
        return typeof input === "string" ? input : (input && input.url) || "";
      }, "");
      var pending = null;
      safe(function () {
        if (internal) return;
        setContext("fetch", url);
        pending = attributePendingRequest("fetch", url, null);
        if (init && typeof init.body === "string") {
          noteHistoryCall(url, init.body);
          noteSpinForm(url, init.body);
        }
      });
      var result = originalFetch.apply(this, arguments);
      safe(function () {
        result.then(function (response) {
          if (internal) return;
          var actual = safe(function () {
            return response.url || url;
          }, url);
          if (pending) pending.url = actual;
          setContext("fetch", actual);
          if (/\/game-api\//.test(actual) && response && typeof response.clone === "function") {
            safe(function () {
              response.clone().json().then(function (json) {
                noteSpinJsonResponse(actual, json);
              }, function () {});
            });
          }
        }, function () {});
      });
      return result;
    };
    wrapped.__elecRecorderToken = INSTANCE_TOKEN;
    window.fetch = wrapped;
  }

  function hookWebSocket() {
    var Original = window.WebSocket;
    if (typeof Original !== "function" || Original.__elecRecorderToken === INSTANCE_TOKEN) return;
    var Wrapped = function (url, protocols) {
      var socket = protocols === undefined ? new Original(url) : new Original(url, protocols);
      safe(function () {
        socket.addEventListener("message", function () {
          setContext("ws", url);
        });
        var originalSend = socket.send;
        socket.send = function (data) {
          safe(function () {
            var size = data ? (data.byteLength || data.length || 0) : 0;
            attributePendingRequest("ws", url, size);
            setContext("ws", url);
            });
          return originalSend.apply(this, arguments);
        };
      });
      return socket;
    };
    Wrapped.prototype = Original.prototype;
    Object.setPrototypeOf(Wrapped, Original);
    // 常量在构造函数上是只读的（继承而来也仍是只读），直接赋值会抛
    // "Cannot assign to read only property 'CONNECTING'"，必须用 defineProperty。
    ["CONNECTING", "OPEN", "CLOSING", "CLOSED"].forEach(function (name) {
      safe(function () {
        Object.defineProperty(Wrapped, name, {
          value: Original[name],
          enumerable: true,
          configurable: true,
        });
      });
    });
    Object.defineProperty(Wrapped, "__elecRecorderToken", { value: INSTANCE_TOKEN, enumerable: false, configurable: true });
    window.WebSocket = Wrapped;
  }

  // 按局分组：局号是 psid，每局可能有 1 把到十几把 spin（免费/续转/乘数阶段）。
  function roundGroups() {
    var rounds = [];
    var index = {};
    state.messages.forEach(function (message) {
      if (message.dir !== "recv") return;
      var json = message.json || {};
      if (json.sid === undefined || json.psid === undefined) return;
      var key = String(json.psid);
      var entry = index[key];
      if (!entry) {
        entry = { roundId: key, spins: [] };
        index[key] = entry;
        rounds.push(entry);
      }
      entry.spins.push({
        sid: String(json.sid),
        st: json.st,
        aw: json.aw === undefined ? null : json.aw,
        synthetic: !!message.synthetic,
      });
    });
    return rounds;
  }

  function spinCounts() {
    return {
      rounds: spin.rounds,
      spins: spin.spins,
      chargedSpins: spin.chargedSpins,
      cascades: spin.cascades,
      bonusSegments: spin.bonusSegments,
      // 免费局要靠历史记录判（开局那把 tba = 0），这里给已收到的统计。
      freeRecords: spin.freeRecords,
      records: spin.records,
      atk: spin.atk,
      headerNames: spin.headers ? Object.keys(spin.headers) : null,
      apiBase: spin.apiBase,
      maxSpinsPerRound: spin.maxSpinsPerRound,
    };
  }

  function snapshot() {
    return {
      recorder: "elec-msg-recorder",
      game: gameId(),
      page: location.href,
      connectedAt: state.connectedAt,
      exportedAt: new Date().toISOString(),
      paused: state.paused,
      stats: {
        scans: state.scans,
        patchedProtos: state.patchedProtos,
        lastScanError: state.lastScanError,
      },
      // 局数 / spin 数分开导出：一局可能有多把 spin。
      spinCounts: spinCounts(),
      rounds: roundGroups(),
      types: state.types,
      messages: state.messages,
    };
  }

  function jsonText() {
    return clipText(JSON.stringify(snapshot(), null, 2));
  }

  function download() {
    var blob = new Blob([jsonText()], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var stamp = new Date().toISOString().replace(/[:.]/g, "-");
    var link = document.createElement("a");
    link.href = url;
    link.download = "elec-messages-" + gameId() + "-" + stamp + ".json";
    link.style.display = "none";
    (document.body || document.documentElement).appendChild(link);
    link.click();
    setTimeout(function () {
      link.remove();
      URL.revokeObjectURL(url);
    }, 5000);
    return link.download;
  }

  // ---- 电子游戏历史记录抓取 -------------------------------------------------
  //
  // 列表和详情是同一个接口，没有单独的详情请求：
  //   BetHistory/Get  dt.bh[] 是"局"，每局的 bd[] 是这一局里的每次下注，
  //                   每条 bd 带 gd——那一步的完整游戏数据（牌面、中奖、余额、下注额）。
  //   BetSummary/Get  dt.bs 只给整段区间的汇总：bc 局数、btba 总下注、btwla 总净输赢、gtwa 总中奖。
  //
  // 翻页是 (bn, lbt) 这一对：bn 从 1 开始递增，lbt 取上一批最后一条的 bt。
  // bn=1 时不带 lbt。服务端不认游标时会一直回同一批，所以每轮都要检查有没有新增，
  // 没有就跳出——否则会死循环。
  //
  // 时间范围靠 dtf/dtt 切窗。单窗口一次拿不完的，靠 (bn, lbt) 在窗口内翻。
  // 同一局可能落在相邻窗口的重叠处，所以按 tid 去重。
  var historyCapture = { apiBase: null, template: null };
  var HISTORY_PATH = /\/web-api\/game-proxy\/v\d+\/BetHistory\/Get/;
  // postForm 需要字面路径，不能从上面这条正则取 source（那样会带上 \d 转义）。
  var HISTORY_API = "/web-api/game-proxy/v2/";

  function parseForm(text) {
    var out = {};
    String(text || "").split("&").forEach(function (pair) {
      if (!pair) return;
      var at = pair.indexOf("=");
      var key = at < 0 ? pair : pair.slice(0, at);
      var value = at < 0 ? "" : pair.slice(at + 1);
      out[decodeURIComponent(key)] = decodeURIComponent(value.replace(/\+/g, " "));
    });
    return out;
  }

  function buildForm(params) {
    return Object.keys(params)
      .filter(function (key) {
        return params[key] !== undefined && params[key] !== null && params[key] !== "";
      })
      .map(function (key) {
        return encodeURIComponent(key) + "=" + encodeURIComponent(params[key]);
      })
      .join("&");
  }

  // 记下游戏自己发过的 BetHistory 请求：地址给我 API 源，表单给我全部业务参数。
  // 这样不用维护一份参数清单，也不会漏掉 pf/wk/btt 这类由后端约定含义的字段。
  function noteHistoryCall(url, body) {
    if (!HISTORY_PATH.test(String(url)) || typeof body !== "string" || !body) return;
    var parsed = parseForm(body);
    if (!parsed.gid || !parsed.atk) return;
    historyCapture.apiBase = safe(function () {
      return new URL(String(url)).origin;
    }, historyCapture.apiBase);
    historyCapture.template = parsed;
  }

  function historyApiBase() {
    if (historyCapture.apiBase) return historyCapture.apiBase;
    if (window.__GOGAME_ELEC_API) return window.__GOGAME_ELEC_API;
    // 试玩页不会自己去查历史，只能从 Spin 的地址推源：两者同源不同前缀。
    if (spin.url || spin.apiBase) {
      var origin = safe(function () {
        return new URL(spin.url || spin.apiBase).origin;
      }, null);
      if (origin) return origin;
    }
    // 兜底：dev 补丁把 api.<任意主机> 固定指向线上域名，这里按同样规则拼。
    var query = new URLSearchParams(location.search);
    if (query.get("testOnline") !== "1") {
      throw new Error("没有抓到 BetHistory 请求，且页面未启用 testOnline=1；先打开一次游戏内历史面板");
    }
    return "https://api." + location.hostname.replace(/^www\./, "") ;
  }

  function historyTemplate() {
    var query = new URLSearchParams(location.search);
    var template = {};
    var captured = historyCapture.template || {};
    Object.keys(captured).forEach(function (key) {
      template[key] = captured[key];
    });
    if (!template.gid) template.gid = gameId();
    // 试玩页的 atk 是登录后由服务端下发的 UUID，只有 Spin 请求里带着它。
    if (!template.atk) template.atk = (spin.template && spin.template.atk) || query.get("ops") || query.get("ot") || "";
    if (!template.pf) template.pf = "2";
    if (!template.btt) template.btt = query.get("btt") || "1";
    if (!template.wk) template.wk = "0_C";
    if (!template.rc) template.rc = "15";
    return template;
  }

  // 挂机健康监测依赖请求不会永远挂住：超时按网络错误收尾，交给 farm 保存后刷新恢复。
  var REQUEST_TIMEOUT_MS = requestTimeoutMs;

  function fetchWithTimeout(url, options, timeoutMs) {
    if (typeof AbortController !== "function" || !timeoutMs) return fetch(url, options);
    var controller = new AbortController();
    var timedOut = false;
    var timer = setTimeout(function () {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    var merged = {};
    Object.keys(options || {}).forEach(function (key) { merged[key] = options[key]; });
    merged.signal = controller.signal;
    return fetch(url, merged).then(function (response) {
      clearTimeout(timer);
      return response;
    }, function (error) {
      clearTimeout(timer);
      if (timedOut) throw spinError("TIMEOUT", "请求超时 " + Math.round(timeoutMs / 1000) + "s");
      throw error;
    });
  }

  function postForm(apiBase, path, params) {
    return fetchWithTimeout(apiBase + path, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      credentials: "include",
      body: buildForm(params),
    }, REQUEST_TIMEOUT_MS).then(function (response) {
      return response.json();
    });
  }

  // 汇总必须和抓取用同一个时间范围，否则 dtf/dtt 缺失时后端回 bc=0，看起来像没抓到。
  function historyReport(from, to) {
    try {
      var params = historyTemplate();
      params.dtf = String(from);
      params.dtt = String(to);
      delete params.bn;
      delete params.lbt;
      delete params.rc;
      return postForm(historyApiBase(), HISTORY_API + "BetSummary/Get", params);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  // options: { days, chunkDays, rc, onProgress }
  // 返回 { gid, apiBase, range, counts, summary, groups }，groups 按 bt 降序。
  function history(options) {
    var opts = options || {};
    var rc = String(opts.rc || 15);
    var days = Number(opts.days || 365);
    var chunkDays = Number(opts.chunkDays || 7);
    var maxPages = typeof opts.maxPages === "number" && opts.maxPages > 0 ? opts.maxPages : 500;
    var skipSummary = !!opts.skipSummary;
    var onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
    var DAY = 86400000;
    var apiBase, template;
    try {
      apiBase = historyApiBase();
      template = historyTemplate();
    } catch (error) {
      return Promise.reject(error);
    }
    if (!template.atk) return Promise.reject(new Error("缺少 atk（游戏 URL 的 ops 参数）"));

    var end = Date.now();
    var start = end - days * DAY;
    var chunk = chunkDays * DAY;
    var seen = {};
    var groups = [];
    var requests = 0;
    var windowsWalked = 0;

    function report(extra) {
      if (!onProgress) return;
      safe(function () {
        onProgress({
          groups: groups.length,
          requests: requests,
          windows: windowsWalked,
          at: new Date().toISOString(),
          extra: extra || null,
        });
      });
    }

    function walkWindow(from, to) {
      var bn = 1;
      var lbt = null;

      function next() {
        var params = {};
        Object.keys(template).forEach(function (key) {
          params[key] = template[key];
        });
        params.dtf = String(from);
        params.dtt = String(to);
        params.rc = rc;
        params.bn = String(bn);
        if (lbt === null) delete params.lbt;
        else params.lbt = String(lbt);

        var previous = lbt;
        requests += 1;
        return postForm(apiBase, HISTORY_API + "BetHistory/Get", params).then(function (json) {
          if (json && json.err) throw new Error("BetHistory 返回错误: " + JSON.stringify(json.err));
          var list = (json && json.dt && json.dt.bh) || [];
          if (!list.length) return;
          for (var i = 0; i < list.length; i += 1) {
            var id = list[i].tid || String(list[i].bt);
            if (seen[id]) continue;
            seen[id] = true;
            groups.push(list[i]);
          }
          // 判据是游标有没有前进，不是本批有没有新增：相邻窗口会重叠，一批全见过但游标
          // 前进了的，必须继续翻，否则窗口后半段会被整体跳过。反过来，服务端不认 (bn, lbt)
          // 时会回同一个 lbt，那就是尽头。
          var nextLbt = list[list.length - 1].bt;
          if (nextLbt === previous) return;
          lbt = nextLbt;
          bn += 1;
          if (bn > maxPages) return;
          return next();
        });
      }

      return next();
    }

    var cursor = end;
    function stepWindows() {
      if (cursor <= start) return Promise.resolve();
      var from = Math.max(start, cursor - chunk);
      // 一次只推一个窗口，方便 onProgress 看进度。
      return walkWindow(from, cursor).then(function () {
        windowsWalked += 1;
        report();
        cursor = from;
        return stepWindows();
      });
    }

    return stepWindows()
      .then(function () {
        groups.sort(function (a, b) {
          return (b.bt || 0) - (a.bt || 0);
        });
        if (skipSummary) return null;
        return historyReport(start, end).catch(function () {
          return null;
        });
      })
      .then(function (summary) {
        var bets = 0;
        groups.forEach(function (group) {
          bets += (group.bd || []).length;
        });
        return {
          gid: template.gid,
          apiBase: apiBase,
          capturedAt: new Date().toISOString(),
          range: { from: start, to: end, days: days },
          counts: { groups: groups.length, bets: bets, requests: requests },
          summary: summary && summary.dt ? summary.dt : null,
          groups: groups,
        };
      });
  }

  function saveJson(payload, prefix) {
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var stamp = new Date().toISOString().replace(/[:.]/g, "-");
    var link = document.createElement("a");
    link.href = url;
    link.download = prefix + "-" + gameId() + "-" + stamp + ".json";
    link.style.display = "none";
    (document.body || document.documentElement).appendChild(link);
    link.click();
    setTimeout(function () {
      link.remove();
      URL.revokeObjectURL(url);
    }, 5000);
    return link.download;
  }

  function historyDownload(options) {
    return history(options).then(function (payload) {
      payload.downloadedAs = saveJson(payload, "elec-history");
      return payload;
    });
  }

  // ---- 边转边收（harvest）-------------------------------------------------------
  //
  // 试玩只保留最近 50 局，服务端会挤掉更早的。挂机时必须定期把最近窗口拉下来并合并，
  // 而且拉回来的「最近 50 条」要确认是齐的：最新一把还没入库、或窗口内局数少于汇总 bc，
  // 就等 5 秒重拉，直到齐为止。
  var harvest = {
    store: {},
    rounds: 0,
    lastAt: 0,
    // 按 spin 行数算节奏：每个 spin 在历史里占一行，窗口只留 50 行。
    lastSpins: 0,
    lastRounds: 0,
    lastCharged: 0,
    attempts: 0,
    lastVerify: null,
    trace: [],
    lastTrigger: null,
    lastThreshold: null,
    lastLoss: 0,
    lastError: null,
    lastErrorCode: null,
    cap: 50,
  };

  function harvestHasSid(sid) {
    var key = String(sid);
    var ids = Object.keys(harvest.store);
    for (var i = 0; i < ids.length; i += 1) {
      var bets = harvest.store[ids[i]].bd || [];
      for (var j = 0; j < bets.length; j += 1) {
        if (String(bets[j].tid) === key) return true;
      }
    }
    return false;
  }

  function harvestMerge(groups) {
    var added = 0;
    for (var i = 0; i < groups.length; i += 1) {
      var round = groups[i];
      var id = round.tid || String(round.bt);
      var old = harvest.store[id];
      if (!old) {
        harvest.store[id] = round;
        added += 1;
        continue;
      }
      // 同一局后来再出现时可能补齐了后面的行（免费/连击分段是陆续落库的）：
      // 谁的行多就用谁，不能因为「已经有这条」就丢掉更完整的版本。
      var oldRows = (old.bd || []).length;
      var newRows = (round.bd || []).length;
      if (newRows > oldRows) harvest.store[id] = round;
    }
    harvest.rounds = Object.keys(harvest.store).length;
    harvest.lastAt = now();
    return added;
  }

  // 免费：一次免费奖励会连送若干局，记录里算「一次免费」。
  // 判据是历史记录里这一局第一把 bd.tba = 0（没扣费），连续的一段免费局合并成一次。
  function harvestFreeRounds() {
    var sorted = harvestRounds();
    var triggers = 0;
    var inside = false;
    for (var i = sorted.length - 1; i >= 0; i -= 1) {
      var first = (sorted[i].bd || [])[0];
      var free = !!(first && first.tba === 0);
      if (free && !inside) triggers += 1;
      inside = free;
    }
    return triggers;
  }

  function harvestRounds() {
    var list = Object.keys(harvest.store).map(function (id) {
      return harvest.store[id];
    });
    list.sort(function (a, b) {
      return (b.bt || 0) - (a.bt || 0);
    });
    return list;
  }

  function harvestStore() {
    var groups = harvestRounds();
    var bets = 0;
    groups.forEach(function (group) {
      bets += (group.bd || []).length;
    });
    return {
      gid: gameId(),
      capturedAt: new Date().toISOString(),
      counts: { groups: groups.length, bets: bets },
      // 抓的过程中被挤掉的局追不回来，用汇总 bc 和入库条数对比就能看出来。
      summaryBc: harvest.lastVerify ? harvest.lastVerify.expected : null,
      verify: harvest.lastVerify,
      groups: groups,
    };
  }

  // 一次拉取 + 校验。complete 为真表示「最近窗口里的局都拿到了，且最新一把已在库里」。
  function harvestOnce(options) {
    var opts = options || {};
    var hours = typeof opts.hours === "number" ? opts.hours : 6;
    return history({
      days: Math.max(1, Math.ceil(hours / 24)),
      chunkDays: 1,
      rc: typeof opts.rc === "number" ? opts.rc : 50,
      // 挂机只需要最近 50 行窗口：只拉第一页，跳过额外的汇总请求，降低接口请求量。
      maxPages: 1,
      skipSummary: true,
      onProgress: opts.onProgress,
    }).then(function (payload) {
      var groups = payload.groups || [];
      var summary = payload.summary;
      var bs = (summary && summary.bs) || null;
      // bc 在赏金大对决上是「下注次数」，不是局数：一局里连击会多出 tba=0 的行，
      // 所以只拿 bc 比局数会永远差一截。btba 是本区间总下注额，拿它比金额是精确的。
      var expectedBets = bs && typeof bs.bc === "number" ? bs.bc : null;
      var expectedAmount = bs && bs.btba !== undefined && bs.btba !== null ? Number(bs.btba) : null;
      var gotBets = 0;
      var gotAmount = 0;
      groups.forEach(function (group) {
        (group.bd || []).forEach(function (bet) {
          gotBets += 1;
          gotAmount += Number(bet.tba) || 0;
        });
      });
      var expected = expectedBets;
      var newestTid = groups.length ? String(groups[0].tid) : null;
      // 最新一把 spin 所属的局必须已经在库里，否则后端还没落库，现在收会缺末尾。
      var coversLatest = !spin.roundId || !groups.length
        ? !!groups.length
        : groups.some(function (group) {
            return String(group.tid) === String(spin.roundId);
          });
      var wanted = expected === null ? groups.length : Math.min(expected, harvest.cap);
      // bc / btba 是服务端按同一批「最近 50 行」算的，只能当参考；
      // 真正的判据是自己转出去的 sid 有没有全部进库。
      var openRound = spin.roundId ? String(spin.roundId) : null;
      // 唯一编号核对：sid 是服务端发的，比行数可靠。
      // 窗口只有 harvest.cap 行，所以只要求「最近 cap 把」必须都在库里；
      // 更早的 sid 已经被窗口按设计挤掉，那是既成事实，只记丢行，不算挂机错误。
      // 当前这一局还没结算，它本来就不在历史里，直接排除。
      var checkable = spin.pendingSids.filter(function (item) {
        return item.round !== openRound;
      });
      var windowCap = harvest.cap || 50;
      var recentSids = checkable.slice(-windowCap);
      var olderSids = checkable.slice(0, Math.max(0, checkable.length - windowCap));
      var missingSids = recentSids.filter(function (item) {
        return !harvestHasSid(item.sid);
      });
      var missingOld = olderSids.filter(function (item) {
        return !harvestHasSid(item.sid);
      });
      var coveredRows = gotBets + (spin.roundSpins || 0);
      var rowsComplete = missingSids.length === 0;
      var enoughByBetCount = expected === null ? groups.length >= wanted : gotBets >= wanted;
      var enoughByAmount = expectedAmount === null ? enoughByBetCount : gotAmount + 1e-9 >= expectedAmount;
      var enough = rowsComplete && enoughByAmount;
      var verify = {
        complete: coversLatest && enough,
        got: groups.length,
        expected: expected,
        wanted: wanted,
        gotBets: gotBets,
        missingSids: missingSids.length,
        missingOldSids: missingOld.length,
        coveredRows: coveredRows,
        playedSpins: spin.spins,
        trackedSids: spin.pendingSids.length,
        gotAmount: Math.round(gotAmount * 100) / 100,
        expectedAmount: expectedAmount,
        newestTid: newestTid,
        latestRoundId: spin.roundId,
        coversLatest: coversLatest,
        at: new Date().toISOString(),
      };
      if (missingSids.length) verify.reason = "有 " + missingSids.length + " 把还没进库（" + missingSids.slice(0, 3).map(function (x) { return x.sid; }).join(",") + "）";
      else if (!coversLatest) verify.reason = "最新一局还没入库";
      else if (!enoughByAmount) verify.reason = "窗口内下注额少于汇总 " + verify.gotAmount + "/" + expectedAmount;
      else if (!enoughByBetCount) verify.reason = "窗口内下注次数少于汇总 " + gotBets + "/" + expected;
      harvest.lastVerify = verify;
      harvest.trace.push({
        at: verify.at, spins: spin.spins, rowsSince: spin.spins - harvest.lastSpins,
        gotBets: gotBets, groups: groups.length, tracked: spin.pendingSids.length,
        missingSids: missingSids.map(function (x) { return x.sid; }),
        oldestTid: groups.length ? String(groups[groups.length - 1].tid) : null,
      });
      if (harvest.trace.length > 40) harvest.trace.shift();
      harvestMerge(groups);
      // 已进库的 sid 无论本轮是否 complete 都要清掉，否则只缺一条时已收齐的会一直累积，
      // 下一轮待核对数量超过窗口容量（50 行）反而把更早的行挤丢。
      spin.pendingSids = spin.pendingSids.filter(function (item) {
        return item.round === openRound || !harvestHasSid(item.sid);
      });
      return { verify: verify, payload: payload };
    });
  }

  // 不全就等 retryDelayMs 再拉，直到齐或次数用完（用完也把已经拿到的入库）。
  function harvestCollect(options) {
    var opts = options || {};
    var retries = typeof opts.retries === "number" ? opts.retries : 5;
    var retryDelayMs = typeof opts.retryDelayMs === "number" ? opts.retryDelayMs : 3000;
    var onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
    harvest.attempts = 0;

    function attempt() {
      harvest.attempts += 1;
      if (onProgress) {
        safe(function () {
          onProgress({ attempt: harvest.attempts, rounds: harvest.rounds });
        });
      }
      return harvestOnce(opts).then(function (result) {
        if (result.verify.complete || harvest.attempts >= retries) return result;
        return new Promise(function (resolve) {
          setTimeout(resolve, retryDelayMs);
        }).then(attempt);
      }, function (error) {
        if (!isTransientError(error)) throw error;
        harvest.lastError = String((error && error.message) || error);
        if (harvest.attempts < retries) {
          return new Promise(function (resolve) {
            setTimeout(resolve, retryDelayMs);
          }).then(attempt);
        }
        return {
          verify: {
            complete: false,
            transient: true,
            reason: "收历史超时: " + String((error && error.message) || error).slice(0, 120),
          },
          payload: null,
        };
      });
    }

    return attempt().then(function (result) {
      harvest.lastError = result.verify.complete ? null : result.verify.reason || "想拿全但没拿到";
      return {
        verify: result.verify,
        rounds: harvest.rounds,
        attempts: harvest.attempts,
        complete: result.verify.complete,
      };
    });
  }

  // ---------------------------------------------------------------------------
  // 协议层自动转（autospin）
  //
  // 不能重放旧请求体：Spin 请求的 id 字段必须等于上一把响应的 sid，每一把都要重编。
  //   请求 = protobuf(payload) --P4--> wire
  //   P4   = insert(shuffle(protobuf, seed = marker + pos), pos, marker)
  //   P4⁻¹ = unshuffle(remove(wire, pos), seed = marker + pos)
  // pos 不写死：每抓到一次真实请求，用 (protobuf, wire) 反解标定一次。
  // ---------------------------------------------------------------------------
  var spin = {
    url: null,
    // 84(Queen of Bounty)：选档位走单独的 Spin/Bonus 请求类型（带 pft），地址也单独记。
    bonusUrl: null,
    reqType: null,
    bonusReqType: null,
    resType: null,
    template: null,
    bonusTemplate: null,
    // 60 等 v2 JSON 游戏：请求是 form-urlencoded，响应是 dt.si；不走 protobuf 编解码。
    jsonMode: false,
    jsonResponseLearned: false,
    // 触发选档位时（响应 nst=3）自动回哪一个 pft（0/1/2，对应 3 个档位）；
    // 默认 random：每次在这 3 个档位里随机选一个；固定档位用 pft 0/1/2。
    pickFeatureType: 0,
    pickMode: "random",
    pendingPick: false,
    lastResp: null,
    picks: 0,
    lastPick: null,
    headers: null,
    apiBase: null,
    pos: null,
    respWire: null,
    pbPending: null,
    wirePending: null,
    lastSid: null,
    lastAt: 0,
    // 局数 / spin 数分开：一局可能有多把 spin。
    roundId: null,
    // 自上次收历史以来自己转出去的 sid；收完核对，缺任何一把就等 5 秒重拉。
    pendingSids: [],
    // 本次会话自己转出去的全部 sid（对账用）。
    allSids: [],
    // 局 = 付费那一把（st = 1）；免费是独立记录，不算局。
    rounds: 0,
    freeRecords: 0,
    records: 0,
    spins: 0,
    roundSpins: 0,
    maxSpinsPerRound: 0,
    // 一局一次扣费；局内 st=4 是连击，21/22 是乘数奖励分段。
    chargedSpins: 0,
    cascades: 0,
    bonusSegments: 0,
    errors: [],
    lastError: null,
    lastErrorCode: null,
    stop: false,
    stopReason: null,
    maxRounds: 10000,
    maxHarvest: 10000,
    running: false,
  };
  var spinEncoding = false;
  var internalFetchDepth = 0;
  // 面板还没挂载时先记着，挂载后补显。
  var renderErrorPanel = null;

  // 面板上的失败提示：协议错误带错误码，其它只给原因（不显示 HTTP 状态码）。
  function showSpinFailure(error) {
    var text = String((error && error.message) || error);
    if (error && error.protocol) {
      var code = String(error.code || "PROTO");
      renderError("协议错误 " + code + " · " + text);
      return code;
    }
    if (error && error.code === "DECODE_FAIL") {
      renderError("解码失败 · " + text.slice(0, 120));
      return "DECODE_FAIL";
    }
    renderError("挂机失败 · " + text.slice(0, 120));
    return null;
  }

  function renderError(text) {
    if (typeof renderErrorPanel !== "function") return;
    safe(function () {
      renderErrorPanel(text);
    });
  }

  function bytesEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
    return true;
  }

  function bytesOf(value) {
    if (!value) return null;
    if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
    if (ArrayBuffer.isView(value) && value.BYTES_PER_ELEMENT === 1) {
      var copy = new Uint8Array(value.length);
      copy.set(value);
      return copy;
    }
    return null;
  }

  // q5i[72]：BigInt 版 xoroshiro，状态不做 32 位掩码 —— 照抄，别"优化"成 uint32。
  function L9K(seed) {
    var value = BigInt(seed);
    this.a = value;
    this.b = value + 1n;
  }
  L9K.prototype.next = function () {
    var s0 = this.a;
    var s1 = this.b;
    this.a = s1;
    s0 ^= s0 << 23n;
    s0 ^= s0 >> 17n;
    s0 ^= s1;
    s0 ^= s1 >> 26n;
    this.b = s0;
    return s1 + s0;
  };
  L9K.prototype.index = function (bound) {
    return Number(this.next() % BigInt(bound));
  };

  function shuffle(buf, seed) {
    var random = new L9K(seed);
    for (var i = buf.length - 1; i > 0; i -= 1) {
      var j = random.index(i + 1);
      var tmp = buf[i];
      buf[i] = buf[j];
      buf[j] = tmp;
    }
    return buf;
  }

  function unshuffle(buf, seed) {
    var random = new L9K(seed);
    var js = [];
    for (var i = buf.length - 1; i > 0; i -= 1) js[i] = random.index(i + 1);
    for (var k = 1; k < buf.length; k += 1) {
      var j = js[k];
      var tmp = buf[k];
      buf[k] = buf[j];
      buf[j] = tmp;
    }
    return buf;
  }

  function encodeWire(protobuf, marker, posRaw) {
    var src = bytesOf(protobuf);
    var pos = posRaw % src.length;
    shuffle(src, marker + posRaw);
    var out = new Uint8Array(src.length + 1);
    out.set(src.subarray(0, pos), 0);
    out[pos] = marker;
    out.set(src.subarray(pos), pos + 1);
    return out;
  }

  // posRaw 传原始值（实测流量里是 9），内部再取模，和页面一致。
  function decodeWire(wire, posRaw) {
    var pos = posRaw % (wire.length - 1);
    var marker = wire[pos];
    var body = new Uint8Array(wire.length - 1);
    body.set(wire.subarray(0, pos), 0);
    body.set(wire.subarray(pos + 1), pos);
    unshuffle(body, marker + posRaw);
    return { bytes: body, marker: marker };
  }

  // 一局可以有多把 spin（免费/续转/乘数阶段），局号是 psid，spin 号是 sid。
  // 所以两个计数器分开维护，不能拿响应条数当局数。
  function noteRound(json) {
    var roundId = json.psid === undefined ? null : String(json.psid);
    spin.spins += 1;
    var st = Number(json.st);
    if (roundId && roundId !== spin.roundId) {
      spin.roundId = roundId;
      // 「局」只算付费的：一个 psid 里只有付费那把是 st = 1，后续连击并进同一局。
      // 赠送的免费是独立记录（自己的 psid，开局就不是 st = 1）：不算局，只多一条记录。
      if (st === 1) spin.rounds += 1;
      else spin.freeRecords += 1;
      spin.records += 1;
      spin.roundSpins = 0;
    }
    spin.roundSpins += 1;
    if (spin.roundSpins > spin.maxSpinsPerRound) spin.maxSpinsPerRound = spin.roundSpins;
    if (st === 1) spin.chargedSpins += 1;
    else if (st === 4) spin.cascades += 1;
    else if (st === 21 || st === 22) spin.bonusSegments += 1;
  }

  // 请求/响应类型靠字段名认，不靠签名 hash（hash 随构建变）。
  // 84 有第二条请求（Spin/Bonus，带 pft），不能混进普通 Spin 的类型/模板里覆盖掉。
  function noteSpin(type, dir, json) {
    if (!type || !json) return;
    if (dir === "send" && json.atk !== undefined) {
      spin.atk = json.atk;
      if (json.cs !== undefined) {
        var pickField = pickConfig && pickConfig.requestField || "pft";
        // 以实际 payload 是否带选择字段为准：67 的普通 Spin 与选择请求共用同一个
        // 带 ps 字段的消息类型，只看 type.fields 会把普通 Spin 也当成选择请求。
        var hasPft = !!(pickConfig && json[pickField] !== undefined);
        if (hasPft) {
          spin.bonusReqType = type;
          if (!spin.bonusTemplate) spin.bonusTemplate = json;
        } else {
          spin.reqType = type;
          if (!spin.template) spin.template = json;
        }
      }
    }
    if (dir === "recv" && json.sid !== undefined && json.psid !== undefined) {
      spin.resType = type;
      noteResponse(json);
      noteRound(json);
    }
  }

  function apiPathOf(url) {
    return String(url || "")
      .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, "")
      .split("?")[0]
      .split("#")[0];
  }

  // v2 JSON 游戏的 Spin 请求是表单（cs=...&ml=...&id=...&atk=...），响应是 dt.si。
  function noteSpinForm(url, body) {
    if (typeof body !== "string" || !body) return;
    var address = String(url || "");
    if (!/\/game-api\//.test(address)) return;
    if (!/\/Spin$/i.test(apiPathOf(address))) return;
    if (body.charAt(0) === "{" || body.indexOf("=") === -1) return;
    var parsed = parseForm(body);
    if (!parsed.id && !parsed.atk) return;
    spin.jsonMode = true;
    if (parsed.atk) spin.atk = parsed.atk;
    if (!spin.template) spin.template = parsed;
  }

  function noteSpinJsonResponse(url, json) {
    if (!json || typeof json !== "object") return;
    var address = String(url || "");
    if (!/\/game-api\//.test(address)) return;
    if (!/\/Spin$/i.test(apiPathOf(address))) return;
    if (json.err) {
      noteProtocolError(json.err, "xhr");
      return;
    }
    var si = json.dt && json.dt.si;
    if (!si || si.sid === undefined || si.psid === undefined) return;
    spin.jsonMode = true;
    spin.jsonResponseLearned = true;
    safe(function () { pushMessage("recv", "SpinJson", si, null); });
    noteResponse(si);
    noteRound(si);
  }

  // 下一步该回什么由上一把响应的 st/nst 决定：
  //   nst = 3  -> 游戏在等选档位，下一把必须是 Spin/Bonus（带 pft）
  //   其余     -> 普通 Spin（id 链照旧）
  function noteResponse(json) {
    if (!json || json.sid === undefined) return;
    spin.lastSid = String(json.sid);
    spin.lastAt = now();
    spin.lastResp = { st: json.st, nst: json.nst };
    spin.pendingPick = !!(pickConfig && Number(json[pickConfig.responseField || "nst"]) === Number(pickConfig.triggerValue));
  }

  // P4 作用在整条 game-api 通道上，不只是 Spin：GameInfo/Get 也是 protobuf → P4。
  // 所以任何一次二进制请求都能给出 (protobuf, wire) 配对，pos 不必等玩家先转一把。
  // protobufjs 的 Writer 有三种形态：本构建里可能是裸 Uint8Array、带 buf/len 的 Writer、
  // 或者要用 finish() 才给出结果。三种都试一遍，别依赖某一种。
  function writerBytes(writer) {
    if (!writer) return null;
    var direct = bytesOf(writer);
    if (direct) return direct;
    var fromBuf = safe(function () {
      if (writer.buf && typeof writer.buf.subarray === "function") {
        return bytesOf(writer.buf.subarray(0, writer.len));
      }
      return null;
    }, null);
    if (fromBuf) return fromBuf;
    return safe(function () {
      return typeof writer.finish === "function" ? bytesOf(writer.finish()) : null;
    }, null);
  }

  function noteSpinPlain(type, writer) {
    var bytes = writerBytes(writer);
    if (bytes) {
      spin.pbPending = { bytes: bytes, at: now() };
      return;
    }
    spin.plainError = "no-bytes:" + safe(function () {
      return typeof writer + ":" + Object.keys(writer || {}).join("|");
    }, "?");
  }

  // 记住 game-api 前缀：完整地址要等第一次 Spin 才知道，但 GameInfo/Get 更早出现，
  // 用它的路径就能推出 Spin 的地址。
  function noteGameApi(url) {
    var address = String(url || "");
    var match = /^(.*\/game-api\/[^/]+\/v\d+\/)/.exec(address);
    if (!match) return;
    spin.apiBase = match[1];
    var path = address.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, "");
    var pickPath = pickConfig && pickConfig.requestPath;
    if (/\/Spin$/i.test(path)) {
      if (!spin.url) spin.url = address;
    }
    // 85 的选择请求就是 v4/Spin（和普通 Spin 同地址），两个地址会同时命中。
    if (pickPath && path.toLowerCase().endsWith("/" + pickPath.toLowerCase())) {
      if (!spin.bonusUrl) spin.bonusUrl = address;
    }
  }

  // 热替换后旧实例的消息没了，但浏览器还留着 performance 资源记录，可用来恢复接口地址。
  function scanResourceUrls() {
    if (spin.url && spin.bonusUrl) return;
    safe(function () {
      if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") return;
      var entries = performance.getEntriesByType("resource") || [];
      for (var i = entries.length - 1; i >= 0; i -= 1) {
        var name = entries[i] && entries[i].name;
        if (typeof name !== "string" || !/\/game-api\//.test(name)) continue;
        noteGameApi(name);
        if (spin.url && spin.bonusUrl) return;
      }
    });
  }

  // 标定 P4 的 pos：真实流量里 (protobuf, wire) 成对出现，wire 比 protobuf 多一个 marker 字节。
  // 不假定 pos 的值，逐个候选位置反解，能还原出原始 protobuf 的那个就是它。
  // 捕获到就立刻显示；没捕获到也不丢，wire 与 protobuf 各自留底，稍后标定时再试。
  function calibrate() {
    if (spin.pos !== null) return spin.pos;
    var pending = spin.pbPending;
    var wire = spin.wirePending;
    if (!pending || !wire) return null;
    if (wire.bytes.length - 1 !== pending.bytes.length) return null;
    for (var pos = 0; pos < wire.bytes.length; pos += 1) {
      if (bytesEqual(decodeWire(wire.bytes, pos).bytes, pending.bytes)) {
        spin.pos = pos;
        return spin.pos;
      }
    }
    return null;
  }

  // 明文字节没抓到（例如请求先于打点发生）时的退路：pos 在本系列游戏恒为 9，
  // 用它解一次真实响应，protobuf 解得开且带 sid 就认这个值。错了会抛错，不会静默用错。
  function calibrateFromResponse(wire) {
    if (spin.pos !== null || !spin.resType) return null;
    var candidates = [9];
    for (var pos = 0; pos < wire.length; pos += 1) {
      if (candidates.indexOf(pos) === -1) candidates.push(pos);
    }
    for (var i = 0; i < candidates.length; i += 1) {
      var json = safe(function () {
        return toJson(spin.resType, spin.resType.decode(decodeWire(wire, candidates[i]).bytes));
      }, null);
      if (json && json.sid !== undefined && json.psid !== undefined) {
        spin.pos = candidates[i];
        return json;
      }
    }
    return null;
  }

  function noteRespWire(url, buffer, responseType) {
    var bytes = safe(function () {
      return bytesOf(buffer);
    }, null);
    spin.respInfo = { responseType: String(responseType), length: bytes ? bytes.length : null };
    if (!bytes || !bytes.length) return;
    spin.respWire = { bytes: bytes, at: now() };
  }

  function noteSpinWire(url, body) {
    var wire = safe(function () {
      return bytesOf(body);
    }, null);
    if (!wire) return;
    var address = String(url || "");
    noteGameApi(address);
    if (!/\/game-api\//.test(address)) return;
    spin.wirePending = { bytes: wire, at: now() };
    calibrate();
  }

  function traceId() {
    var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    var out = "";
    for (var i = 0; i < 8; i += 1) out += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
    return out;
  }

  function spinPayload(opts, template) {
    var base = template || spin.template || {};
    var payload = {};
    Object.keys(base).forEach(function (key) {
      payload[key] = base[key];
    });
    // 一局都没转过也有兜底：atk 从任意 game-api 请求里取，其余按页面参数补。
    var query = new URLSearchParams(location.search);
    if (payload.atk === undefined) payload.atk = spin.atk;
    if (payload.btt === undefined) payload.btt = Number(query.get("btt") || 1);
    if (payload.pf === undefined) payload.pf = 2;
    if (payload.wk === undefined) payload.wk = "0_C";
    // id 是链：必须等于上一把响应的 sid，第一把用 "0"。
    payload.id = spin.lastSid ? String(spin.lastSid) : "0";
    if (opts.cs !== undefined) payload.cs = opts.cs;
    if (opts.ml !== undefined) payload.ml = opts.ml;
    if (opts.fb !== undefined) payload.fb = opts.fb;
    if (payload.fb === undefined) payload.fb = false;
    return payload;
  }

  function resolvePickFeature() {
    var values = pickConfig && Array.isArray(pickConfig.values) ? pickConfig.values : [0, 1, 2];
    if (spin.pickMode === "random") return values[Math.floor(Math.random() * values.length)];
    var fixed = Number(spin.pickFeatureType);
    return values.indexOf(fixed) !== -1 ? fixed : values[0];
  }

  // 84 的 Spin/Bonus 比普通 Spin 多一个 pft 字段（字段号 41，int32）。
  // 实测两者请求体长度差 3 字节：tag(41)=C8 02 + 值；即使 pft=0 也显式编码。
  var PICK_FIELD_NUMBER = pickConfig && Number(pickConfig.requestFieldNumber) || 41;

  function varintBytes(value) {
    var out = [];
    var v = value < 0 ? (value >>> 0) : value;
    while (v > 0x7f) {
      out.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    out.push(v);
    return out;
  }

  function appendInt32Field(bytes, fieldNo, value) {
    var head = varintBytes((fieldNo << 3) | 0);
    var body = varintBytes(Number(value) || 0);
    var out = new Uint8Array(bytes.length + head.length + body.length);
    out.set(bytes, 0);
    out.set(head, bytes.length);
    out.set(body, bytes.length + head.length);
    return out;
  }

  // 按上一把响应决定下一把的接口、请求类型和 payload。
  // 普通 Spin 和 Spin/Bonus 的字段/URL 都不同，不能拿同一个模板硬套。
  function spinRequestPlan(opts) {
    var pick = !!spin.pendingPick;
    var payload = spinPayload(opts, pick && spin.bonusTemplate ? spin.bonusTemplate : spin.template);
    delete payload[pickConfig && pickConfig.requestField || "pft"];
    var url;
    var reqType;
    var extraPft;
    if (pick) {
      var requestPath = pickConfig && pickConfig.requestPath || "Spin/Bonus";
      url = spin.bonusUrl || (spin.apiBase ? spin.apiBase + requestPath : null);
      if (!url) throw spinError("PICK_URL", "还没抓到 " + requestPath + " 地址：先在游戏里触发并手动选一次档位");
      var pft = resolvePickFeature();
      spin.lastPick = pft;
      if (spin.bonusReqType) {
        reqType = spin.bonusReqType;
        payload[pickConfig && pickConfig.requestField || "pft"] = pft;
      } else {
        // 没在真实流量里见过选档位请求时，用普通 Spin 编码后补 pft 字段；
        // 这样只手动转过一把普通 Spin 也能自动选档位，不必先手动触发一次选择。
        reqType = spin.reqType;
        if (!reqType) throw spinError("NO_REQ_TYPE", "还没抓到 Spin 请求类型：先在游戏里转一把");
        extraPft = pft;
      }
    } else {
      url = spin.jsonMode && spin.apiBase
        ? spin.apiBase + "Spin"
        : (spin.url || (spin.apiBase ? spin.apiBase + "Spin" : null));
      if (!url) throw spinError("NO_URL", "还没抓到 game-api 地址：等游戏进主界面");
      reqType = spin.reqType;
      if (!spin.jsonMode && !reqType) throw spinError("NO_REQ_TYPE", "还没抓到 Spin 请求类型：先在游戏里转一把");
    }
    return { url: url, reqType: reqType, payload: payload, pick: pick, extraPft: extraPft };
  }

  function spinEncodePayload(payload, reqType, extraPft) {
    var type = reqType || spin.reqType;
    if (!type) throw new Error("还没抓到 Spin 请求类型：先在游戏里转一把");
    spinEncoding = true;
    try {
      var writer = type.encode(type.fromObject(payload));
      var bytes = writerBytes(writer);
      if (extraPft !== undefined && extraPft !== null) {
        bytes = appendInt32Field(bytes, PICK_FIELD_NUMBER, extraPft);
      }
      return bytes;
    } finally {
      spinEncoding = false;
    }
  }

  function decodeAt(wire, pos) {
    var decoded = decodeWire(wire, pos);
    spinEncoding = true;
    try {
      return toJson(spin.resType, spin.resType.decode(decoded.bytes));
    } finally {
      spinEncoding = false;
    }
  }

  function spinDecodeResponse(wire) {
    if (!spin.resType) throw new Error("还没抓到 Spin 响应类型");
    if (spin.pos === null) {
      var probed = calibrateFromResponse(wire);
      if (probed) return probed;
      throw new Error("P4 插入位置还没标定：先在游戏里转一把");
    }
    var firstError = null;
    try {
      return decodeAt(wire, spin.pos);
    } catch (error) {
      firstError = error;
    }
    // 偶发解不开（pos 漂移、服务端换了包装、中途夹了别的帧）也别直接放弃：
    // 把每个候选位置都试一遍，能解出带 sid 的就认，并纠正 spin.pos。
    for (var pos = 0; pos < wire.length; pos += 1) {
      if (pos === spin.pos) continue;
      var json = safe(function () {
        return decodeAt(wire, pos);
      }, null);
      if (json && json.sid !== undefined) {
        spin.pos = pos;
        return json;
      }
    }
    // 全试过都不行：把原始字节留底，导出里能看到，方便离线判断是不是网关错误页。
    var bytes = new Uint8Array(wire);
    spin.lastFailBytes = {
      at: now(),
      length: bytes.length,
      base64: safe(function () {
        return btoa(Array.prototype.map.call(bytes, function (b) { return String.fromCharCode(b); }).join(""));
      }, null),
      head: safe(function () {
        return Array.prototype.map.call(bytes.subarray(0, 32), function (b) {
          return ("0" + b.toString(16)).slice(-2);
        }).join(" ");
      }, null),
    };
    // 到底是「网关错误页」还是「P4/protobuf 变了」，从前几个字节就能看出来。
    var kind = safe(function () {
      var first = bytes[0];
      if (first === 0x3c) return "html";            // '<'
      if (first === 0x7b || first === 0x5b) return "json"; // '{' '['
      if (first === 0x1f && bytes[1] === 0x8b) return "gzip";
      return "binary";
    }, "binary");
    spin.lastFailBytes.kind = kind;
    var error = spinError(
      "DECODE_FAIL",
      "响应解码失败（" + bytes.length + " 字节，" + kind + "，头部 " + (spin.lastFailBytes.head || "") + "）: " +
        String((firstError && firstError.message) || firstError)
    );
    error.failBytes = spin.lastFailBytes;
    throw error;
  }

  // 请求头照抄真实流量（Content-Type / Authorization），只换掉 trace id。
  function spinHeaders() {
    var headers = { "content-type": "application/octet-stream" };
    var captured = spin.headers || {};
    Object.keys(captured).forEach(function (name) {
      if (/^x-app-trace-id$/i.test(name)) return;
      headers[name] = captured[name];
    });
    headers["x-app-trace-id"] = traceId();
    return headers;
  }

  function spinFormHeaders() {
    var headers = { "content-type": "application/x-www-form-urlencoded" };
    var captured = spin.headers || {};
    Object.keys(captured).forEach(function (name) {
      if (/^x-app-trace-id$/i.test(name) || /^content-type$/i.test(name)) return;
      headers[name] = captured[name];
    });
    headers["x-app-trace-id"] = traceId();
    return headers;
  }

  function spinPostForm(payload, url) {
    // 自己发的请求不能被 hookFetch 再记一次，否则同一把响应会 noteRound 两遍。
    internalFetchDepth += 1;
    var pending;
    try {
      pending = fetchWithTimeout(url || spin.url, {
        method: "POST",
        headers: spinFormHeaders(),
        credentials: "include",
        body: buildForm(payload),
      }, REQUEST_TIMEOUT_MS);
    } finally {
      internalFetchDepth -= 1;
    }
    return pending.then(function (response) {
      if (response.ok) return response.json();
      return response.text().then(function (text) {
        var body = null;
        try {
          body = JSON.parse(text);
        } catch (parseError) {
          body = null;
        }
        var code = body ? serverErrCode(body) : "NETWORK";
        var message = body
          ? "服务端错误 " + code + ": " + String(body.msg || body.message || body.err || text).slice(0, 200)
          : "网关未返回协议体" + (text ? "（" + text.slice(0, 80) + "）" : "");
        var error = spinError(code, message);
        error.status = response.status;
        if (body) {
          error.protocol = true;
          error.serverErr = body;
        }
        throw error;
      });
    }).then(function (json) {
      if (json && json.err) {
        var perr = spinError(serverErrCode(json.err), "服务端返回错误: " + JSON.stringify(json.err));
        perr.protocol = true;
        perr.serverErr = json.err;
        throw perr;
      }
      var si = json && json.dt && json.dt.si;
      return si || json;
    });
  }

  // 错误统一带码：面板和日志都按「码 + 原文」显示，机器好认、人也好读。
  function spinError(code, message) {
    var error = new Error(message);
    error.code = String(code);
    return error;
  }

  // 超时/断网可能是瞬时波动：重试下一把通常就好了，不能让挂机因此停止。
  function isTransientError(error) {
    if (!error || error.protocol) return false;
    var code = String(error.code || "");
    var status = Number(error.status || 0);
    var text = String((error && error.message) || error);
    if (code === "TIMEOUT" || code === "ETIMEDOUT" || code === "ECONNRESET" || code === "ECONNREFUSED") return true;
    if (code === "NETWORK" && !error.protocol) return true;
    if (status === 408 || status === 425 || status === 429 || status >= 500) return true;
    if (/Failed to fetch|NetworkError|Load failed|fetch failed|network error|timeout|timed out|请求超时|网络/i.test(text)) return true;
    return false;
  }

  // 服务端 err 的形状不固定，挑一个像 code 的字段出来。
  function serverErrCode(err) {
    if (err && typeof err === "object") {
      var cand = ["code", "c", "cd", "errCode", "errorCode", "ec", "r"];
      for (var i = 0; i < cand.length; i += 1) {
        if (err[cand[i]] !== undefined && err[cand[i]] !== null) return String(err[cand[i]]);
      }
    }
    return "SERVER";
  }

  function spinPost(wire, url) {
    return fetchWithTimeout(url || spin.url, {
      method: "POST",
      headers: spinHeaders(),
      credentials: "include",
      body: wire,
    }, REQUEST_TIMEOUT_MS).then(function (response) {
      if (response.ok) return response.arrayBuffer();
      // 失败时服务端会带一段错误体：优先用里面的业务码，没有才退回 HTTP 状态码。
      return response.text().then(function (text) {
        var body = null;
        try {
          body = JSON.parse(text);
        } catch (parseError) {
          body = null;
        }
        var code = body ? serverErrCode(body) : "NETWORK";
        // 无响应体时不给状态码当主文案（面板只看协议错误），原始状态留在 error.status。
        var message = body
          ? "服务端错误 " + code + ": " + String(body.msg || body.message || body.err || text).slice(0, 200)
          : "网关未返回协议体" + (text ? "（" + text.slice(0, 80) + "）" : "");
        var error = spinError(code, message);
        error.status = response.status;
        if (body) {
          error.protocol = true;
          error.serverErr = body;
        }
        throw error;
      });
    }).then(function (buffer) {
      // 解不开也带码：面板给「解码失败 DECODE_FAIL」而不是底层 RangeError 原文。
      try {
        return spinDecodeResponse(new Uint8Array(buffer));
      } catch (decodeError) {
        // spinDecodeResponse 自己已经带码并留底，这里只补一层兜底。
        if (decodeError && decodeError.code) throw decodeError;
        throw spinError("DECODE_FAIL", "响应解码失败（" + buffer.byteLength + " 字节）: " + String((decodeError && decodeError.message) || decodeError));
      }
    });
  }

  function pushSynthetic(payload, wire, json, plan) {
    var nowAt = now();
    var stamp = new Date().toISOString();
    [
      { dir: "send", type: plan.reqType ? typeLabel(plan.reqType) : "SpinForm", length: wire ? wire.length : null, json: payload },
      { dir: "recv", type: spin.resType ? typeLabel(spin.resType) : "SpinJson", length: null, json: json },
    ].forEach(function (item) {
      state.seq += 1;
      state.messages.push({
        seq: state.seq,
        ts: stamp,
        atMs: nowAt,
        dir: item.dir,
        type: item.type,
        types: [item.type],
        source: "autospin",
        url: plan.url,
        length: item.length,
        json: item.json,
        synthetic: true,
      });
    });
    if (state.messages.length > MAX_MESSAGES) {
      state.messages.splice(0, state.messages.length - MAX_MESSAGES);
    }
  }

  function spinState() {
    return {
      url: spin.url,
      bonusUrl: spin.bonusUrl,
      pos: spin.pos,
      jsonMode: !!spin.jsonMode,
      hasReqType: spin.jsonMode ? !!spin.template : !!spin.reqType,
      hasBonusReqType: !!spin.bonusReqType,
      hasResType: spin.jsonMode ? !!spin.jsonResponseLearned : !!spin.resType,
      template: spin.template,
      pendingPick: !!spin.pendingPick,
      pickFeatureType: spin.pickFeatureType,
      pickMode: spin.pickMode,
      picks: spin.picks,
      lastPick: spin.lastPick,
      lastResp: spin.lastResp,
      lastSid: spin.lastSid,
      rounds: spin.rounds,
      spins: spin.spins,
      chargedSpins: spin.chargedSpins,
      cascades: spin.cascades,
      bonusSegments: spin.bonusSegments,
      // 免费局要靠历史记录判（开局那把 tba = 0），这里给已收到的统计。
      freeRecords: spin.freeRecords,
      records: spin.records,
      atk: spin.atk,
      headerNames: spin.headers ? Object.keys(spin.headers) : null,
      apiBase: spin.apiBase,
      maxSpinsPerRound: spin.maxSpinsPerRound,
      running: spin.running,
      // 标定排查用：两边各自抓到多少字节，对不上就是配对没成功。
      debug: {
        protobufLength: spin.pbPending ? spin.pbPending.bytes.length : null,
        wireLength: spin.wirePending ? spin.wirePending.bytes.length : null,
        respWireLength: spin.respWire ? spin.respWire.bytes.length : null,
        respInfo: spin.respInfo || null,
        plainError: spin.plainError || null,
      },
      stop: spin.stop,
      stopReason: spin.stopReason || null,
      // 收历史节奏：自上次收历史以来累计 spin 数 >= harvestEvery 就收。
      harvestEvery: spin.harvestEvery || null,
      harvestRows: spin.harvestRows || null,
      harvestThreshold: harvest.lastThreshold || null,
      spinsSinceHarvest: spin.spins - harvest.lastSpins,
      lastErrorCode: spin.lastErrorCode || null,
      lastFailBytes: spin.lastFailBytes || null,
      lastError: spin.lastError || null,
      harvested: harvest.rounds,
      freeRecords: spin.freeRecords,
      records: spin.records,
      errors: spin.errors.slice(-5),
    };
  }

  // 一次一局：编 payload → P4 → POST → P4⁻¹ → 解 protobuf。
  // 任何一步失败都算错误；stopOnError（默认开）为真时立刻停止后续请求。
  function autospin(options) {
    var opts = options || {};
    var total = typeof opts.count === "number" ? opts.count : 50;
    // 默认 200ms：上一把的响应回来之后才发下一把，间隔只是不再贴脸打。
    var delay = typeof opts.delayMs === "number" ? opts.delayMs : 200;
    // 默认吞掉：挂机产生的报文不进记录器列表，只计数。要看就传 silent: false。
    var silent = opts.silent !== false;
    // 到量就停：局数满上限、或已入库的历史条数满上限，默认各 1 万。
    var maxRounds = typeof opts.maxRounds === "number" ? opts.maxRounds : 10000;
    var maxHarvest = typeof opts.maxHarvest === "number" ? opts.maxHarvest : 10000;
    spin.maxRounds = maxRounds;
    spin.maxHarvest = maxHarvest;
    var stopOnError = opts.stopOnError !== false;
    var onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
    if (opts.pft === undefined || opts.pft === null || String(opts.pft) === "random") {
      spin.pickMode = pickConfig && pickConfig.defaultMode === "fixed" ? "fixed" : "random";
      if (pickConfig && pickConfig.defaultFeatureType !== undefined) {
        spin.pickFeatureType = Number(pickConfig.defaultFeatureType);
      }
    } else {
      var pftValue = Number(opts.pft);
      var pickValues = pickConfig && Array.isArray(pickConfig.values) ? pickConfig.values : [0, 1, 2];
      if (!(Math.floor(pftValue) === pftValue && pickValues.indexOf(pftValue) !== -1)) {
        return Promise.reject(new Error("pft 可用值为 " + pickValues.join("/") + " 或 random，收到 " + opts.pft));
      }
      spin.pickMode = "fixed";
      spin.pickFeatureType = pftValue;
    }
    if (spin.running) return Promise.reject(new Error("autospin 已经在跑"));
    if (spin.jsonMode) {
      if (!spin.template || !spin.jsonResponseLearned) {
        return Promise.reject(new Error("还没抓到 Spin 请求/响应：先在游戏里转一把"));
      }
    } else if (!spin.reqType || !spin.resType) {
      return Promise.reject(new Error("还没抓到 Spin 请求/响应类型：先在游戏里转一把"));
    }
    if (!spin.url && spin.apiBase) spin.url = spin.apiBase + "Spin";
    if (!spin.url) return Promise.reject(new Error("还没抓到 game-api 地址：等游戏进主界面"));
    if (!spin.jsonMode) {
      if (spin.pos === null && spin.respWire) {
        safe(function () {
          calibrateFromResponse(spin.respWire.bytes);
        });
      }
      if (spin.pos === null) return Promise.reject(new Error("P4 插入位置还没标定：等游戏发出第一个请求"));
    }
    spin.running = true;
    spin.stop = false;
    spin.stopReason = null;
    spin.lastError = null;
    spin.lastErrorCode = null;
    renderError(null);
    var done = 0;
    var errorHarvestDone = false;

    function report(extra) {
      var progress = {
        done: done,
        total: total,
        lastSid: spin.lastSid,
        rounds: spin.rounds,
        spins: spin.spins,
        chargedSpins: spin.chargedSpins,
        cascades: spin.cascades,
        freeRecords: spin.freeRecords,
      records: spin.records,
        harvested: harvest.rounds,
        errors: spin.errors.length,
      };
      if (extra) Object.keys(extra).forEach(function (key) { progress[key] = extra[key]; });
      if (onProgress) safe(function () { onProgress(progress); });
      return progress;
    }

    function pause() {
      if (!delay) return Promise.resolve();
      return new Promise(function (resolve) { setTimeout(resolve, delay); });
    }

    function retryTransient(error) {
      var text = String((error && error.message) || error);
      var code = String((error && error.code) || "UNKNOWN");
      spin.lastError = (code === "UNKNOWN" ? "" : code + " · ") + text;
      var last = spin.errors[spin.errors.length - 1];
      if (!last || last.message !== text) {
        spin.errors.push({
          at: new Date().toISOString(),
          protocol: false,
          transient: true,
          code: code,
          message: text,
        });
      }
      // 瞬时错误不设 spin.stop，不抓历史也不中断；等一会儿重新发下一把。
      safe(function () {
        if (typeof console !== "undefined" && console.warn) console.warn("[ELEE] spin 瞬时错误，稍后重试: " + text);
      });
      report({ error: text, errorCode: code === "UNKNOWN" ? null : code, transient: true });
      var waitMs = typeof opts.retryDelayMs === "number" ? opts.retryDelayMs : 3000;
      return new Promise(function (resolve) {
        setTimeout(resolve, waitMs);
      }).then(step);
    }

    function handleSpinError(error) {
      if (isTransientError(error)) return retryTransient(error);
      return failWith(error);
    }

    function failWith(error) {
      var text = String((error && error.message) || error);
      var code = String((error && error.code) || "UNKNOWN");
      // 出错就停：不再发下一把。
      spin.stop = true;
      // 只记录、只展示协议侧的错误码；HTTP/解码这类不往面板上放码。
      var protoCode = showSpinFailure(error);
      spin.lastErrorCode = protoCode;
      spin.stopReason = !protoCode
        ? "挂机失败"
        : (error && error.protocol ? "协议错误 " + protoCode : "错误 " + protoCode);
      spin.lastError = protoCode ? protoCode + " · " + text : text;
      // 同一把失败会走两层 catch，重复的只记一条。
      var last = spin.errors[spin.errors.length - 1];
      if (!last || last.message !== text) {
        spin.errors.push({ at: new Date().toISOString(), protocol: !!(error && error.protocol), code: protoCode, message: text });
      }
      spin.lastError = spin.lastError;
      // 挂机报错不许悄悄吞掉：控制台留全量，面板给原因/协议码。
      safe(function () {
        if (typeof console !== "undefined" && console.error) console.error("[ELEE] spin 失败 " + (protoCode || "") + ": " + text);
      });
      report({ error: text, errorCode: protoCode, stopped: spin.stopReason });
      // 服务器报错时先把已经转出的历史抓一次入库，再停挂机；历史抓取失败也不能盖掉原始错误。
      if (errorHarvestDone) throw error;
      errorHarvestDone = true;
      return harvestCollect({
        retries: 1,
        retryDelayMs: 0,
        onProgress: function (info) {
          report({ phase: "harvest", harvestAttempt: info.attempt, harvested: info.rounds });
        },
      }).then(function (result) {
        report({ phase: "spin", harvest: result });
        throw error;
      }, function (harvestError) {
        safe(function () {
          if (typeof console !== "undefined" && console.error) console.error("[ELEE] 报错后抓历史失败: " + String((harvestError && harvestError.message) || harvestError).slice(0, 160));
        });
        throw error;
      });
    }

    // 历史窗口是「最近 50 条下注行」，每个 spin 恰好一行，所以节奏必须按 spin 数算，
    // 不能按扣费局数：一局带连击时 50 造局会产生上百把 spin，早的就被挤掉了。默认 30 留余量。
    // 外层节奏：满多少局收一次历史。
    var harvestEvery = opts.harvestEvery === 0 ? 0 : (typeof opts.harvestEvery === "number" ? opts.harvestEvery : 50);
    // 服务端窗口是「最近 50 条下注行」，一个 spin 一行 —— 不是 50 局。
    // 阈值必须比窗口小：攒满 50 行时窗口刚好被填满，一旦中间多出几行（落库延迟、
    // 页面自己转的一把），最早的行就被挤掉，实测就是这么丢的（50 行里有 2 把找不到）。
    // 45 留 5 行余量，既覆盖这点偏移，也不会过早频繁请求。
    var harvestRows = typeof opts.harvestRows === "number" && opts.harvestRows > 0 ? opts.harvestRows : 45;
    var windowRows = typeof opts.windowRows === "number" ? opts.windowRows : 50;
    var reserveRows = 0;
    spin.harvestEvery = harvestEvery;
    spin.harvestRows = harvestRows;
    spin.windowRows = windowRows;
    spin.reserveRows = reserveRows;
    var harvestPauseMs = typeof opts.harvestPauseMs === "number" ? opts.harvestPauseMs : 10000;
    // 收历史前先等一会，让刚转出的行落到服务端，避免第一次拉取必然缺尾部而多打一轮请求。
    var harvestDelayMs = typeof opts.harvestDelayMs === "number" && opts.harvestDelayMs > 0 ? opts.harvestDelayMs : 0;

    // 收到需要停手：抓历史期间一把都不转，抓完再歇 harvestPauseMs 才继续。
    // 触发规则：
    //   1) 只在「这一局转完」的边界上收（nst = 1），半局的记录服务端还没结算；
    //   2) 主节奏是满 50 局；
    //   3) harvestRows / harvestHardRows 只在显式打开时生效（默认关），
    //      因为服务端窗口是 50 行、50 局往往超过 50 行，开了就等于提前收。
    // nst = 下一次的状态：1 表示这局结束了，可以收；4/21/22 表示还要继续转。
    function roundClosed(json) {
      return Number(json && json.nst) === 1;
    }

    function rowsThreshold() {
      return Math.min(harvestRows, windowRows);
    }

    function maybeHarvest(json) {
      if (!harvestEvery) return Promise.resolve();
      var rowsSince = spin.spins - harvest.lastSpins;
      var roundsSince = spin.rounds - harvest.lastRounds;
      // 不强制等局结束：进行中的局本来就不在历史里，核对时也排除了它。
      // 等它转完反而会让窗口溢出（单局最长 19 行），把更早的行挤掉。
      var closed = roundClosed(json);
      var threshold = rowsThreshold();
      var rowsDue = rowsSince >= threshold;
      // 局数只在整局结束时当兜底（例如一直没有新的行累积）。
      var roundsDue = closed && roundsSince >= harvestEvery;
      if (!rowsDue && !roundsDue) return Promise.resolve();
      harvest.lastThreshold = threshold;
      report({ phase: "harvest" });
      var preDelay = harvestDelayMs > 0
        ? new Promise(function (resolve) { setTimeout(resolve, harvestDelayMs); })
        : Promise.resolve();
      return preDelay.then(function () {
        return harvestCollect({
          retries: 5,
          retryDelayMs: 3000,
          onProgress: function (info) {
            report({ phase: "harvest", harvestAttempt: info.attempt, harvested: info.rounds });
          },
        });
      }).then(function (result) {
        // 历史暂时没收齐不能停挂机：可能正处在免费/连击局里，这一局还没结算，
        // 服务端要等整局结束才把记录落库。继续转，下一轮收历史再核对。
        var complete = !!(result && result.verify && result.verify.complete);
        if (!complete) {
          harvest.lastError = (result && result.verify && result.verify.reason) || "未知原因";
        } else {
          harvest.lastError = null;
          // 自己攒了 rowsSince 行，服务端只给回来更少 = 中间有行被挤掉，补不回来。
          // 正在转的这一局的行走不进历史，要从差额里扣掉，否则每轮都会误报。
          var gotRows = (result && result.verify && result.verify.gotBets) || 0;
          var openRows = spin.roundSpins || 0;
          harvest.lastLoss = Math.max(0, rowsSince - gotRows - openRows);
          if (harvest.lastLoss) {
            // 丢行是既成事实，不是挂机错误：红字留给真正的失败，这里只进状态行。
            harvest.lastTrigger = (harvest.lastTrigger || "") + " · 丢 " + harvest.lastLoss + " 行";
          }
        }
        harvest.lastSpins = spin.spins;
        harvest.lastCharged = spin.chargedSpins;
        harvest.lastRounds = spin.rounds;
        report({ phase: "spin", harvest: result });
        if (!harvestPauseMs) return;
        return new Promise(function (resolve) {
          setTimeout(resolve, harvestPauseMs);
        });
      });
    }

    // 到量就停：局满 1 万、且每条记录都已入库（不只是「收了 N 条」）。
    function limitReached() {
      if (maxRounds && spin.rounds >= maxRounds) {
        // 局数满了先确保历史都对齐，缺的补齐再停，避免最后几条没入库。
        return harvest.rounds >= spin.records
          ? "局数已满 " + maxRounds
          : null;
      }
      if (maxHarvest && harvest.rounds >= maxHarvest) return "记录已满 " + maxHarvest;
      return null;
    }

    // 收尾再收一次历史:最后一局之后不会再有 maybeHarvest,
    // 尾巴那把不收就永远缺(窗口再滚几行就被挤掉了)。
    function finalHarvest() {
      if (!harvestEvery) return Promise.resolve(null);
      var rowsSince = spin.spins - harvest.lastSpins;
      if (rowsSince <= 0) return Promise.resolve(null);
      report({ phase: "harvest" });
      return harvestCollect({
        retries: 5,
        retryDelayMs: 3000,
        onProgress: function (info) {
          report({ phase: "harvest", harvestAttempt: info.attempt, harvested: info.rounds });
        },
      }).then(function (result) {
        harvest.lastSpins = spin.spins;
        harvest.lastRounds = spin.rounds;
        report({ phase: "spin", harvest: result });
        return result;
      }, function (error) {
        throw error;
      });
    }

    function step() {
      var limit = limitReached();
      if (limit) {
        spin.stopReason = limit;
        spin.stop = true;
        return finalHarvest().then(function () { return report({ stopped: limit }); });
      }
      if (spin.stop || done >= total) {
        return finalHarvest().then(function () { return report(); });
      }
      // 局数已满、但还有记录没入库：不再下注，只补历史。
      if (maxRounds && spin.rounds >= maxRounds && harvest.rounds < spin.records) {
        report({ phase: "harvest" });
        return harvestCollect({ retries: 5, retryDelayMs: 3000, onProgress: function (info) {
          report({ phase: "harvest", harvestAttempt: info.attempt, harvested: info.rounds });
        } }).then(function (result) {
          report({ phase: "spin", harvest: result });
          if (harvest.rounds >= spin.records) {
            spin.stopReason = "局数已满 " + maxRounds;
            spin.stop = true;
            return report({ stopped: spin.stopReason });
          }
          return new Promise(function (resolve) { setTimeout(resolve, harvestPauseMs); }).then(step);
        });
      }
      return pause().then(function () {
        if (spin.stop || done >= total) return report();
        var plan;
        var wire;
        try {
          plan = spinRequestPlan(opts);
          wire = spin.jsonMode
            ? null
            : encodeWire(spinEncodePayload(plan.payload, plan.reqType, plan.extraPft), Math.floor(Math.random() * 256), spin.pos);
        } catch (error) {
          return failWith(error);
        }
        if (plan.pick) spin.picks += 1;
        return (spin.jsonMode ? spinPostForm(plan.payload, plan.url) : spinPost(wire, plan.url)).then(function (json) {
          if (json && json.err) {
            var perr = spinError(serverErrCode(json.err), "服务端返回错误: " + JSON.stringify(json.err));
            perr.protocol = true;
            perr.serverErr = json.err;
            throw perr;
          }
          if (!json || json.sid === undefined) throw spinError("NO_SID", "响应里没有 sid");
          spin.lastError = null;
          spin.lastErrorCode = null;
          noteResponse(json);
        // 记下这把属于哪一局：还在进行中的局不会出现在历史里，不能算「缺」。
        spin.pendingSids.push({ sid: String(json.sid), round: String(json.psid === undefined ? json.sid : json.psid) });
        spin.allSids.push({ sid: String(json.sid), round: String(json.psid === undefined ? json.sid : json.psid) });
        if (spin.allSids.length > 20000) spin.allSids.splice(0, spin.allSids.length - 20000);
          done += 1;
          noteRound(json);
          if (!silent) pushSynthetic(plan.payload, wire, json, plan);
          report({ last: { sid: json.sid, st: json.st, aw: json.aw, tw: json.tw } });
          // 每满 harvestEvery 把 spin 收一次历史：窗口只留最近 50 行，不收就被挤掉了。
          return maybeHarvest(json).then(step);
        }).catch(handleSpinError);
      });
    }

    // 先收一次底：进游戏时页面自己转过几把，不先入库，等第一次攒满 50 行时
    // 它们已经被服务端窗口挤掉，按 sid 核对就会永远缺这几条。
    return harvestCollect({ retries: 5, retryDelayMs: 3000, onProgress: function (info) {
      report({ phase: "harvest", harvestAttempt: info.attempt, harvested: info.rounds });
    } }).then(function () {
      harvest.lastSpins = spin.spins;
      harvest.lastRounds = spin.rounds;
      // 底已入库，之后的 sid 核对只针对挂机自己转出来的。
      spin.pendingSids.length = 0;
      return step();
    }).then(function (progress) {
      spin.running = false;
      return progress;
    }, function (error) {
      spin.running = false;
      throw error;
    });
  }

  function autospinStop() {
    spin.stop = true;
    return spinState();
  }

  function describeType(type, depth) {
    if (!type || !type.fields) return null;
    var out = { name: type.name, fullName: type.fullName, fields: {} };
    Object.keys(type.fields).forEach(function (name) {
      var field = type.fields[name];
      var item = { id: field.id, type: field.type, rule: field.rule || null };
      if (depth > 0 && field.resolvedType) item.nested = describeType(field.resolvedType, depth - 1);
      out.fields[name] = item;
    });
    return out;
  }

  // 对账：本次转出多少把、库里对上多少把、缺哪几把。
  function coverage() {
    var stored = {};
    Object.keys(harvest.store).forEach(function (id) {
      (harvest.store[id].bd || []).forEach(function (bet) {
        stored[String(bet.tid)] = true;
      });
    });
    // 当前这一局还没结算,它的把本来就不在历史里,不能算缺。
    var open = spin.roundId ? String(spin.roundId) : null;
    var trackable = spin.allSids.filter(function (item) { return item.round !== open; });
    var missing = trackable.filter(function (item) { return !stored[item.sid]; });
    // 还没到收历史阈值的那几行属于「待收」:它本来就该等下一轮收,不是丢失。
    // allSids 是按转出顺序排的,收完之后的下标都是待收区。
    var pendingCut = spin.allSids.length - Math.max(0, spin.spins - harvest.lastSpins);
    var pending = missing.filter(function (item) {
      return spin.allSids.indexOf(item) >= pendingCut;
    });
    var lost = missing.filter(function (item) { return pending.indexOf(item) < 0; });
    return {
      spun: trackable.length,
      stored: trackable.length - missing.length,
      missing: missing.length,
      pending: pending.length,
      lost: lost.length,
      missingSids: lost.slice(-20).map(function (item) { return item.sid; }),
      storeRounds: Object.keys(harvest.store).length,
      spunRounds: spin.records,
    };
  }

  function handover() {
    return {
      at: new Date().toISOString(),
      store: harvest.store,
      harvest: {
        rounds: harvest.rounds,
        lastSpins: harvest.lastSpins,
        lastRounds: harvest.lastRounds,
        lastCharged: harvest.lastCharged,
        lastVerify: harvest.lastVerify,
      },
      spin: {
        rounds: spin.rounds,
        freeRecords: spin.freeRecords,
        records: spin.records,
        spins: spin.spins,
        chargedSpins: spin.chargedSpins,
        cascades: spin.cascades,
        bonusSegments: spin.bonusSegments,
        maxSpinsPerRound: spin.maxSpinsPerRound,
        roundId: spin.roundId,
        lastSid: spin.lastSid,
        template: spin.template,
        bonusTemplate: spin.bonusTemplate,
        atk: spin.atk,
        reqType: spin.reqType,
        bonusReqType: spin.bonusReqType,
        resType: spin.resType,
        resTypeLabel: typeLabel(spin.resType),
        reqTypeLabel: typeLabel(spin.reqType),
        bonusReqTypeLabel: typeLabel(spin.bonusReqType),
        url: spin.url,
        bonusUrl: spin.bonusUrl,
        jsonMode: spin.jsonMode,
        jsonResponseLearned: spin.jsonResponseLearned,
        pendingPick: spin.pendingPick,
        lastResp: spin.lastResp,
        picks: spin.picks,
        lastPick: spin.lastPick,
        apiBase: spin.apiBase,
        pos: spin.pos,
        headers: spin.headers,
      },
    };
  }

  function restore(snapshot) {
    if (!snapshot) return false;
    safe(function () {
      harvest.store = snapshot.store || {};
      harvest.rounds = Object.keys(harvest.store).length;
      var h = snapshot.harvest || {};
      harvest.lastSpins = h.lastSpins || 0;
      harvest.lastRounds = h.lastRounds || 0;
      harvest.lastCharged = h.lastCharged || 0;
      harvest.lastVerify = h.lastVerify || null;
      var s = snapshot.spin || {};
      ["rounds", "freeRecords", "records", "spins", "chargedSpins", "cascades",
       "bonusSegments", "maxSpinsPerRound", "lastSid", "template", "bonusTemplate", "atk", "url",
       "bonusUrl", "apiBase", "pos", "headers", "pendingPick", "jsonMode", "jsonResponseLearned",
       "lastResp", "picks", "lastPick"].forEach(function (key) {
        if (s[key] !== undefined && s[key] !== null) spin[key] = s[key];
      });
      spin.roundId = s.roundId || null;
      if (s.resType) spin.resType = s.resType;
      else if (s.resTypeLabel) spin.resType = state.types[s.resTypeLabel] || spin.resType;
      if (s.reqType) spin.reqType = s.reqType;
      else if (s.reqTypeLabel) spin.reqType = state.types[s.reqTypeLabel] || spin.reqType;
      if (s.bonusReqType) spin.bonusReqType = s.bonusReqType;
      scanTypeTree(spin.reqType);
      scanTypeTree(spin.resType);
      scanTypeTree(spin.bonusReqType);
      scanResourceUrls();
    });
    return true;
  }

  // 页面内热替换：把新版本的源码字符串喂进来即可，不用重开浏览器。
  function install(source) {
    var snapshot = handover();
    try {
      (0, eval)(String(source));
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
    var next = window.__ELEE_REC;
    if (!next || next === window.__ELEE_REC_OLD) return { ok: false, error: "新版本没有注册 __ELEE_REC" };
    safe(function () {
      if (next.restore) next.restore(snapshot);
    });
    return { ok: true, restored: snapshot.harvest.rounds };
  }

  window.__ELEE_REC_TOKEN = INSTANCE_TOKEN;
  window.__ELEE_REC = {
    token: INSTANCE_TOKEN,
    handover: handover,
    restore: restore,
    install: install,
    coverage: coverage,
    // 现场看协议字段（含嵌套），用来确认错误码字段叫什么。
    spinTypes: function (depth) {
      return {
        req: describeType(spin.reqType, typeof depth === "number" ? depth : 1),
        res: describeType(spin.resType, typeof depth === "number" ? depth : 1),
      };
    },
    json: snapshot,
    text: jsonText,
    download: download,
    clear: function () {
      state.messages.length = 0;
      state.seq = 0;
      // 计数一起归零：只清消息的话，面板上的局/spin 会带着上一轮的数，
      // 对账口径也会跟着上一轮，看起来永远缺。
      spin.allSids.length = 0;
      spin.pendingSids.length = 0;
      spin.rounds = 0;
      spin.freeRecords = 0;
      spin.records = 0;
      spin.spins = 0;
      spin.chargedSpins = 0;
      spin.cascades = 0;
      spin.bonusSegments = 0;
      spin.roundSpins = 0;
      spin.maxSpinsPerRound = 0;
      // 协议链不能随计数器清掉：清了之后下一把会发 id=0，选档位中途也可能漏掉 pendingPick。
      // roundId / lastSid / pendingPick / lastResp 保留，继续接上一把的 id 链。
      spin.picks = 0;
      spin.lastPick = null;
      spin.stop = false;
      spin.stopReason = null;
      spin.errors.length = 0;
      spin.lastErrorCode = null;
      spin.lastError = null;
      harvest.lastSpins = 0;
      harvest.lastRounds = 0;
      harvest.lastCharged = 0;
      harvest.lastLoss = 0;
      harvest.lastTrigger = null;
      harvest.trace.length = 0;
      safe(function () {
        if (typeof renderErrorPanel === "function") renderErrorPanel("");
      });
    },
    pause: function () {
      state.paused = true;
    },
    resume: function () {
      state.paused = false;
    },
    types: function () {
      return state.types;
    },
    scan: function () {
      return scanModules();
    },
    // 协议层自动转：编 payload → P4 → POST → P4⁻¹ → 解 protobuf。
    //   autospin({ count, delayMs, cs, ml, stopOnError, onProgress })
    // stopOnError 默认 true：任何一步出错立刻停，不再发后续请求。
    autospin: autospin,
    autospinStop: autospinStop,
    autospinState: spinState,
    // 边转边收：只取最近窗口并合并，用来对付试玩的 50 局上限。
    harvest: harvestCollect,
    harvestTrace: function () { return harvest.trace.slice(); },
    harvestStore: harvestStore,
    harvestDownload: function (options) {
      var payload = harvestStore();
      payload.downloadedAs = saveJson(payload, "elec-harvest");
      return payload;
    },
    // 历史记录：抓全部、下载、查看抓到的请求模板。
    history: history,
    historyDownload: historyDownload,
    historyState: function () {
      return {
        apiBase: safe(historyApiBase, null),
        template: historyCapture.template,
      };
    },
  };

  // 热替换：摘掉旧面板，旧副本靠令牌自动失效（见 isActive）。
  safe(function () {
    var oldPanel = document.getElementById("elec-msg-recorder-controls");
    if (oldPanel && oldPanel.parentNode) oldPanel.parentNode.removeChild(oldPanel);
  });

  // 每个挂钩独立兜住：一个挂钩抛错不能连带后面全部失效（曾经 WS 常量赋值抛错，
  // 结果 protobuf 扫描一次都没跑）。
  // 热替换时把旧实例收到的历史/计数接过来，面板与计数接着显示。
  if (carry) restore(carry);

  [hookXhr, hookFetch, hookWebSocket].forEach(function (hook) {
    safe(function () {
      hook();
    });
  });
  scanModules();
  scanResourceUrls();

  var fastUntil = now() + SCAN_FAST_TILL;
  (function tick() {
    safe(scanModules);
    setTimeout(tick, now() < fastUntil ? SCAN_FAST_MS : SCAN_SLOW_MS);
  })();

  safe(function () {
    function mountControls() {
      if (!document.body) return setTimeout(mountControls, 200);
      if (document.getElementById("elec-msg-recorder-controls")) return;

      var panel = document.createElement("div");
      panel.id = "elec-msg-recorder-controls";
      panel.style.cssText = [
        "position:fixed", "right:8px", "top:8px", "z-index:2147483647",
        "display:flex", "flex-direction:column", "gap:3px", "padding:5px",
        "border-radius:5px", "font:12px/1.3 monospace", "color:#0f0",
        "background:#000b", "border:1px solid #0f08", "pointer-events:auto",
        "user-select:none", "opacity:.82",
      ].join(";");

      // 三行分开：报文条数、局数、spin 次数。免费的续转单独一行，
      // 因为「转了 N 把」和「玩了 N 局」不是一回事。
      var status = document.createElement("div");
      status.style.cssText = "padding:1px 3px;color:#9f9;white-space:nowrap";
      panel.appendChild(status);

      var spinStatus = document.createElement("div");
      spinStatus.style.cssText = "padding:1px 3px;color:#ff9;white-space:nowrap";
      panel.appendChild(spinStatus);

      // 错误单独一行红字，不跟计数混在一起。
      var errorStatus = document.createElement("div");
      errorStatus.style.cssText = "padding:1px 3px;color:#f55;white-space:normal;max-width:640px";
      panel.appendChild(errorStatus);
      renderErrorPanel = function (text) {
        errorStatus.textContent = text ? "错误 " + text : "";
        errorStatus.style.display = text ? "" : "none";
      };
      if (spin.lastError) renderErrorPanel(spin.lastError);

      function updateStatus() {
        status.textContent = "MSG " + state.messages.length + (state.paused ? " · 已暂停" : "");
        var free = spin.freeRecords;
        var running = spin.running ? " · 挂机中" : "";
        var roundCap = spin.maxRounds ? "/" + spin.maxRounds : "";
        var harvestCap = spin.maxHarvest ? "/" + spin.maxHarvest : "";
        spinStatus.textContent =
          "局 " + spin.rounds + roundCap +
          " · 记录 " + spin.records +
          " · spin " + spin.spins +
          (free ? " · 免费 " + free + " 次" : "") +
          " · 历史 " + harvest.rounds + harvestCap +
          (harvest.lastLoss ? " · 丢" + harvest.lastLoss : "") +
          (spin.errors.length ? " · 错 " + spin.errors.length : "") +
          (spin.lastErrorCode ? " · 错误 " + spin.lastErrorCode : "") +
          (spin.stopReason ? " · 已停 " + spin.stopReason : "") +
          running;
      }

      function addAction(label, title, action) {
        var actionEl = document.createElement("div");
        actionEl.textContent = label;
        actionEl.title = title;
        actionEl.style.cssText = [
          "padding:3px 6px", "border-radius:3px", "cursor:pointer",
          "background:#111c", "border:1px solid #0f06", "text-align:center",
        ].join(";");
        actionEl.addEventListener("click", function (event) {
          event.stopPropagation();
          safe(action);
          updateStatus();
        });
        panel.appendChild(actionEl);
        return actionEl;
      }

      addAction("导出", "下载 elec proto 报文 JSON", download);
      var pauseAction = addAction("暂停", "暂停或恢复报文记录", function () {
        state.paused = !state.paused;
        pauseAction.textContent = state.paused ? "继续" : "暂停";
      });
      addAction("清空", "清空已记录的报文与计数", function () {
        clear();
      });
      var historyAction = addAction("历史", "抓取全部投注历史并下载 JSON", function () {
        if (historyAction.__running) return;
        historyAction.__running = true;
        historyAction.textContent = "抓取…";
        historyDownload({
          onProgress: function (progress) {
            historyAction.textContent = "历史 " + progress.groups;
          },
        })
          .then(function (payload) {
            console.log("[GOGAME-DEV] 历史已下载", payload.downloadedAs, payload.counts);
          })
          .catch(function (error) {
            console.error("[GOGAME-DEV] 历史抓取失败", error);
          })
          .then(function () {
            historyAction.__running = false;
            historyAction.textContent = "历史";
          });
      });
      addAction("挂机", "自动 spin 并每 50 局收一次历史", function () {
        if (spin.running) {
          autospinStop();
          return;
        }
        autospin({ count: 1000 }).catch(function (error) {
          safe(function () {
            showSpinFailure(error);
          });
          console.error("[GOGAME-DEV] 挂机失败", error);
        });
      });
      addAction("收历史", "抓最近窗口并校验是否齐全，合并入库", function () {
        harvestCollect({ onProgress: function () {} }).then(function (result) {
          console.log("[GOGAME-DEV] 收历史", result);
          if (!result.complete) {
            safe(function () {
              renderError("收历史不全 · " + (result.verify && result.verify.reason || "未知原因"));
            });
          }
        }, function (error) {
          safe(function () {
            renderError("收历史失败 " + String((error && error.message) || error).slice(0, 160));
          });
          console.error("[GOGAME-DEV] 收历史失败", error);
        });
      });
      document.body.appendChild(panel);
      setInterval(updateStatus, 500);
      updateStatus();
    }
    mountControls();
    window.addEventListener("keydown", function (event) {
      if (event.ctrlKey && event.altKey && (event.key === "m" || event.key === "M")) download();
    }, true);
    console.log("[GOGAME-DEV] elec 报文记录已启用: __ELEE_REC.download()");
  });
})();
