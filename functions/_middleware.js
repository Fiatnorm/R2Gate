// Cloudflare Pages global middleware: routes every request (including paths
// that match repository files) through the single dist/_worker.js handler.
import worker from "../dist/_worker.js";

export function onRequest(context) {
  return worker.fetch(context.request, context.env, context);
}
