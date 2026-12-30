# Projects on Pile

A project can stand on a repository in [SlopKit Pile](https://slopkit.dev) instead of GitLab. A Thread is then what a merge request is on GitLab. Projects on GitLab work as before.

## Set it up

1. Give the server the address of your Pile: `PILE_URL=https://pile.example.com`. The admin sends tokens to this address only.
2. In Pile, make an agent for Roast, and a token for that agent: level `write`, only the repositories of this project, no managing and no releasing. Roast refuses a token that may do more, and one that belongs to a person.
3. In Roast's admin choose **New project**, then **Pile** as the host, paste the token, load the repositories and pick one.
4. Embed the toolbar in the preview as on GitLab ([embed](embed.md)). The **CI setup** dialog fills in the values: `data-change-request-id` is `$PILE_THREAD`, and the review secret is a secret of the Check that puts up the preview.

The token has to reach every repository that a Thread works on. Pile does not show a Thread to a token that reaches only a part of it.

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

- **Approve, land or start a Thread.** Roast shows a link to the Thread instead. Its token belongs to an agent, and only a person may decide.
- **Wake an agent.** A comment is a line in the Thread's log. Pile does not know who the visitor is, so their words are a report and not an instruction.
- **Delete.** Pile's log keeps everything. A comment that was taken back is said to be taken back.
- **Read more than 10,000 entries of a Thread's log.** Answers after that do not appear in Roast.
