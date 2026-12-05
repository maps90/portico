/*
 * Portico Spaces client. Loaded by a Space page:  <script src="/vendor/portico-space.js"></script>
 *
 * The page runs in an opaque-origin sandbox with no network. portico.call() asks the
 * parent page (Portico's trusted shell) to run a tool as the person viewing the Space;
 * the shell checks the tool is declared and approved (asking the viewer for "Ask first"
 * tools) and posts the result back. Nothing here holds a credential.
 */
(function () {
  "use strict";
  var seq = 0;
  var pending = new Map();

  window.addEventListener("message", function (event) {
    // Only the shell (our parent) answers calls.
    if (event.source !== window.parent) return;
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
      window.parent.postMessage({ type: "portico:call", id: id, tool: String(tool), args: args || {} }, "*");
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
