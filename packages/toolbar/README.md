# @slopkit/roast-toolbar

Comments on a live page for [SlopKit Roast](https://roast.slopkit.dev). Somebody clicks what they mean, writes, and sends. The comment goes to Roast with a picture of the page, and from there to a merge request on GitLab or a Thread in SlopKit Pile.

```sh
npm install @slopkit/roast-toolbar @slopkit/ui
```

```js
import "@slopkit/ui/forms/vk-button.js";
import "@slopkit/ui/forms/vk-input.js";
import "@slopkit/ui/forms/vk-textarea.js";
import { createFeedback } from "@slopkit/roast-toolbar";

const feedback = createFeedback({
  apiUrl: "https://roast.example.com",
  projectId: "a7c0719df74313bf",
  getToken: () => fetch("/roast-token").then((response) => response.text()),
});
button.addEventListener("click", () => feedback.start());
```

`getToken` answers a production token of the project, which your server makes with the project's review secret. The options are in `index.d.ts`, the setup in [the docs](https://gitlab.techtailors.net/slopkit/roast/-/blob/main/docs/embed.md#feedback-mode).

A page without a bundler loads the toolbar from the Roast server instead, with `data-mode="feedback"`.
