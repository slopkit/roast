/**
 * Sends what a person does in the agent chat, and shows in the chat what did
 * not get through. A refused prompt has no agent turn behind it, so its turn
 * ends here; otherwise the chat would hold back every later prompt.
 */
export function wireAgentActions(chat, { prompt, cancel }) {
  const showError = (text) =>
    chat.appendUpdate({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text },
      _meta: { error: true },
    });
  chat.addEventListener("prompt", (event) => {
    const text = String(event.detail?.text ?? "").trim();
    if (!text) return;
    prompt(text).catch((error) => {
      showError(`Your message was not sent: ${error.message}`);
      chat.finishTurn();
    });
  });
  chat.addEventListener("stop", () => {
    cancel().catch((error) => showError(`The agent was not stopped: ${error.message}`));
  });
}
