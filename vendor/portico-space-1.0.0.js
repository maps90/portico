/*
 * Portico Spaces client. Loaded by a Space page:  <script src="/vendor/portico-space-1.0.0.js"></script>
 *
 * The page runs in an opaque-origin sandbox with no network. portico.call() asks
 * Portico's trusted shell (the parent page) to run a tool as the person viewing the
 * Space. Calls travel over a private MessageChannel port the shell hands this page on
 * its first load; nothing else (another window, a page this frame navigates to) can
 * use it. Calls made before the port arrives wait for it. Nothing here holds a credential.
 */
(function () {
  "use strict";
  var seq = 0;
  var pending = new Map();
  var port = null;
  var queued = [];

  function onResult(event) {
    var m = event.data;
    if (!m || m.type !== "portico:result" || !pending.has(m.id)) return;
    var p = pending.get(m.id);
    pending.delete(m.id);
    if (m.ok) {
      p.resolve(m.result);
    } else {
      var err = new Error(m.message || m.error || "call failed");
      err.code = m.error || "error";
      p.reject(err);
    }
  }

  window.addEventListener("message", function (event) {
    if (port || event.source !== window.parent) return;
    var m = event.data;
    if (!m || m.type !== "portico:port" || !event.ports || !event.ports[0]) return;
    port = event.ports[0];
    port.onmessage = onResult;
    queued.forEach(function (msg) { port.postMessage(msg); });
    queued = [];
  });

  /** First text block of an MCP tool result. */
  function text(result) {
    var c = (result && result.content) || [];
    for (var i = 0; i < c.length; i++) if (c[i] && c[i].type === "text") return c[i].text;
    return "";
  }

  function call(tool, args) {
    return new Promise(function (resolve, reject) {
      var id = ++seq;
      pending.set(id, { resolve: resolve, reject: reject });
      var msg = { type: "portico:call", id: id, tool: String(tool), args: args || {} };
      if (port) port.postMessage(msg);
      else queued.push(msg);
    }).then(function (result) {
      if (result && result.isError) {
        var err = new Error(text(result) || "tool error");
        err.code = "tool_error";
        err.result = result;
        throw err;
      }
      return result;
    });
  }

  window.portico = {
    /** Run a declared tool as the viewer. Resolves with its MCP result; rejects on refusal or tool error. */
    call: call,
    /** Like call(), resolving with the first text block parsed as JSON (or the raw text if it is not JSON). */
    json: function (tool, args) {
      return call(tool, args).then(function (r) {
        var t = text(r);
        try { return JSON.parse(t); } catch (e) { return t; }
      });
    },
    text: text,
  };
})();
