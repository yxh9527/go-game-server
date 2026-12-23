// 用法：playwright-cli run-code --filename=doc135/script/xhr-hook-135.js
// 只装钩子，不导航。装完之后手动 goto / reload，钩子会在每个新文档里重建。
//
// 记录内容（window.__net）：
//   url/from  —— 改写前/改写后的 URL
//   req       —— XHR body，ArrayBuffer/视图转 base64
//   resp      —— 响应体，同上；另有 status、content-type
//   hdr_*     —— 每个请求头
//   stack     —— send() 时的 JS 调用栈（字符串形式，含 blob:...:1:列号）
async page => {
  await page.addInitScript(() => {
    // 本地入口的 origin 是 127.0.0.1，游戏自己把首标签重命名成 api 拼出 API 域名
    // （sk.xghostx.top -> api.xghostx.top），本地解析不到。这里改成真域名。
    // 生产入口（sk.xghostx.top/135/index.html）不需要这段，改成 return u 即可。
    var API = 'https://api.xghostx.top';
    function fix(u) {
      if (typeof u !== 'string') return u;
      var m = /^https:\/\/api\.[^/]+(\/.*)?$/.exec(u);
      if (!m || u.indexOf(API) === 0) return u;
      return API + (m[1] || '/');
    }

    function b64(u8) {
      var s = '', CH = 0x8000;
      for (var i = 0; i < u8.length; i += CH)
        s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
      return btoa(s);
    }
    function dump(v) {
      try {
        if (v == null) return null;
        if (v instanceof ArrayBuffer) return { kind: 'ab', b64: b64(new Uint8Array(v)) };
        if (ArrayBuffer.isView(v))
          return {
            kind: v.constructor.name,
            b64: b64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)),
          };
        return { kind: typeof v, text: String(v).slice(0, 4000) };
      } catch (e) {
        return { kind: 'err', text: String(e) };
      }
    }

    window.__net = [];
    var oOpen = XMLHttpRequest.prototype.open;
    var oSend = XMLHttpRequest.prototype.send;
    var oHeader = XMLHttpRequest.prototype.setRequestHeader;

    XMLHttpRequest.prototype.open = function (m, u) {
      this.__h = { m: m, from: String(u), to: String(fix(u)) };
      arguments[1] = this.__h.to;
      return oOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
      if (this.__h) this.__h['h_' + k] = v;
      return oHeader.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (body) {
      var self = this;
      var rec = {
        url: (self.__h && self.__h.to) || '',
        from: (self.__h && self.__h.from) || '',
        m: self.__h && self.__h.m,
        hdrs: self.__h || {},
        req: dump(body),
        stack: new Error().stack,
        t: Date.now(),
      };
      window.__net.push(rec);
      self.addEventListener('loadend', function () {
        rec.status = self.status;
        try {
          rec.ct = self.getResponseHeader('content-type');
        } catch (e) {}
        rec.resp = dump(self.response);
      });
      return oSend.apply(this, arguments);
    };

    if (window.fetch) {
      var oFetch = window.fetch.bind(window);
      window.fetch = function (input, init) {
        if (typeof input === 'string') input = fix(input);
        else if (input && input.url) {
          var next = fix(input.url);
          if (next !== input.url) input = new Request(next, input);
        }
        return oFetch(input, init);
      };
    }
  });
  return 'xhr-hook-135 installed';
}
