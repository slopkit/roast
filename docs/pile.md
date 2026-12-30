# Projects on Pile

A project can stand on a repository in [SlopKit Pile](https://slopkit.dev) instead of GitLab. A Thread is then what a merge request is on GitLab. Projects on GitLab work as before.

## Set it up

1. Give the server the address of your Pile: `PILE_URL=https://pile.example.com`. The admin sends tokens to this address only.
2. In Pile, make an agent for Roast, and a token for that agent: level `write`, only the repositories of this project, no managing and no releasing. Roast refuses a token that may do more, and one that belongs to a person. Make it signed in as yourself: Roast's agent then works for you, and the Threads it starts wait for you.
3. In Roast's admin choose **New project**, then **Pile** as the host, paste the token, load the repositories and pick one.
4. Embed the toolbar in the preview as on GitLab ([embed](embed.md)). The **CI setup** dialog fills in the values: `data-change-request-id` is `$PILE_THREAD`, and the review secret is a secret of the Check that puts up the preview.

The token has to reach every repository that a Thread works on. Pile does not show a Thread to a token that reaches only a part of it.

## Comments that start a Thread

On a live page there is no Thread yet. With `data-mode="feedback"` the toolbar shows **Comment on this page**. The visitor clicks what they mean, writes, and sends. See [feedback mode](embed.md#feedback-mode).

The first comment makes Roast's agent start a Thread, called `Feedback:` and the comment's first words. Each comment is a message in it, with a picture of the page, the element, the address, the size of the window and the browser. Later comments from the same browser tab go to the same Thread until it ends, or until the visitor chooses **Start a new one**.

Which Workflow the Thread gets:

- the Workflow Template named `roast` of the repository or the Organisation, if there is one. In a repository it is the file `.pile/workflows/roast.toml`;
- otherwise `feedback`, which Pile brings along: you read the feedback and choose the Workflow that the Thread goes on with. A repository or the Organisation can have its own file with that name, for example to offer fewer Workflows;
- on an older Pile, one Stage in which you decide what becomes of the feedback.

The first Stage has to belong to a person. Anybody who sees the page can write a comment, so Roast starts no Thread with a workflow that begins with an agent. Such feedback starts at most 20 Threads a day for each project.

The Thread is started in the repository's own project, not in a stack that the repository also belongs to.

## Comments on the preview of a Thread

A page that a Thread's Check put up knows its Thread: Pile gives every Check `PILE_THREAD`. Comments there belong into that Thread and not into a new one. With `data-change-request-id` the toolbar does that by itself.

An app that talks to Roast through a server of its own can keep the button of the live page, `data-mode="feedback"`. When the toolbar asks it to start a change request, it answers with `PILE_THREAD` and a token for that Thread alone. [Solomon](https://solomon.wito.dev) does it this way.

## What happens where

| In Roast | In Pile |
|---|---|
| Somebody submits comments | One message per comment, written by Roast's agent. The text stands in a quoted block, with the name the visitor gave |
| They add a screenshot | An Artifact of the Thread, named in the message |
| Comment is **in progress** | Somebody pushed to the Thread's branch after the comment |
| Comment is **resolved** | The repository landed, or somebody resolved it in Roast. That is then said in the Thread |
| Answer under a comment | A message in the Thread with the comment's code, such as `r-1f0c33a2`. The code is at the end of the comment's message |
| Preview address | The newest preview that a Check of the Thread put up |

## What Roast does not do there

- **Approve or land a Thread, or start one without feedback.** Roast shows a link to Pile instead. Its token belongs to an agent, and only a person may decide.
- **Wake an agent.** A comment is a line in the Thread's log. Pile does not know who the visitor is, so their words are a report and not an instruction.
- **Delete.** Pile's log keeps everything. A comment that was taken back is said to be taken back.
- **Read more than 10,000 entries of a Thread's log.** Answers after that do not appear in Roast.
