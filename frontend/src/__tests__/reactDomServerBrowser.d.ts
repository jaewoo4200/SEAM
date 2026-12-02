// react-dom/server.browser ships without its own declarations; it has the
// same API as react-dom/server (used by renderMarkup.ts).
declare module "react-dom/server.browser" {
  export * from "react-dom/server";
}
