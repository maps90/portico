/*
 * Portico Spaces client 1.1.0. Loaded by a Space page:
 *   <link rel="stylesheet" href="/vendor/portico-space-1.1.0.css">
 *   <script src="/vendor/portico-space-1.1.0.js"></script>
 * 1.1.0 adds: the viewer's light/dark theme (data-theme on <html>, kept in sync),
 * portico.theme, portico.onTheme(fn) and portico.colors() for chart series, and deep
 * links: portico.params() / portico.setParams({...}) keep state in the Space's URL so
 * "Copy link" shares exactly what the viewer sees.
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

  var themeListeners = [];
  var params = {};
  var readyListeners = [];
  function applyTheme(theme) {
    if (theme !== "light" && theme !== "dark") return;
    document.documentElement.setAttribute("data-theme", theme);
    window.portico.theme = theme;
    themeListeners.forEach(function (fn) { try { fn(theme); } catch (e) { /* a listener's bug is its own */ } });
  }

  function onResult(event) {
    var m = event.data;
    if (m && m.type === "portico:theme") return applyTheme(m.theme);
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
    if (m.params && typeof m.params === "object") params = m.params;
    applyTheme(m.theme);
    readyListeners.forEach(function (fn) { try { fn(); } catch (e) { /* listener bug */ } });
    readyListeners = [];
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
    /** "light" or "dark": the viewer's Portico theme (set once the shell connects). */
    theme: "light",
    /** Call fn(theme) whenever the viewer switches theme (re-colour charts here). */
    onTheme: function (fn) { themeListeners.push(fn); },
    /** Chart series colours for the current theme, from portico-space-1.1.0.css. */
    colors: function () {
      var cs = getComputedStyle(document.documentElement);
      return [1, 2, 3, 4, 5, 6].map(function (i) { return cs.getPropertyValue("--chart-" + i).trim(); });
    },
    /** Deep-link state from the Space's URL (strings only). Read it in portico.ready(). */
    params: function () { var o = {}; for (var k in params) o[k] = params[k]; return o; },
    /**
     * Replace the deep-link state (strings; null/"" removes a key). The shell writes it to
     * the page URL, so "Copy link" and reloads come back to this view.
     */
    setParams: function (next) {
      var clean = {};
      for (var k in next) {
        if (next[k] !== null && next[k] !== undefined && next[k] !== "") clean[String(k)] = String(next[k]);
      }
      params = clean;
      if (port) port.postMessage({ type: "portico:params", params: clean });
    },
    /** Run fn once the shell has connected (theme and params are known). */
    ready: function (fn) { if (port) fn(); else readyListeners.push(fn); },
    /** A design token for the current theme, e.g. portico.token("fg-muted"). */
    token: function (name) { return getComputedStyle(document.documentElement).getPropertyValue("--" + name).trim(); },
  };
})();
