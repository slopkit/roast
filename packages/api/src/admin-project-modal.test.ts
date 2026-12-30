import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

type Listener = (event: { target: unknown; currentTarget: unknown }) => void;

/** The parts of an element the admin page touches while it draws the project list. */
class FakeElement {
  innerHTML = "";
  textContent = "";
  loading = false;
  open = false;
  listeners = new Map<string, Listener[]>();
  classList = { add() {}, remove() {}, toggle() {} };

  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener() {}
  setAttribute() {}
  querySelectorAll() {
    return [];
  }

  /** Deliver an event that `target` sent and that reached this element. */
  receive(type: string, target: unknown) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ target, currentTarget: this });
    }
  }
}

class FakeRoot extends FakeElement {
  elements = new Map<string, FakeElement>();

  querySelector(selector: string): FakeElement {
    const found = this.elements.get(selector) ?? new FakeRoot();
    this.elements.set(selector, found);
    return found;
  }
}

test("only the project modal's own close empties the project form", async (t) => {
  const globals = globalThis as unknown as { document?: unknown };
  const before = globals.document;
  globals.document = { body: new FakeElement(), getElementById: () => new FakeElement() };
  t.after(() => {
    globals.document = before;
  });
  t.mock.method(globalThis, "fetch", async () => Response.json({ projects: [], plugins: [] }));

  const url = new URL("../../admin/project-list.js", import.meta.url);
  const { renderProjects } = await import(fileURLToPath(url));
  const root = new FakeRoot();
  renderProjects(root, { name: "Admin" }, { reboot() {}, loadConnections() {} });

  const modal = root.querySelector("#project-modal");
  const form = root.querySelector("#project-form");
  form.innerHTML = "<vk-combobox></vk-combobox>";

  // `vk-combobox` sends a bubbling `vk-close` whenever its list closes.
  modal.receive("vk-close", new FakeElement());
  assert.equal(form.innerHTML, "<vk-combobox></vk-combobox>", "picking a project emptied the form");

  modal.receive("vk-close", modal);
  assert.equal(form.innerHTML, "", "closing the modal should reset the form");
});
