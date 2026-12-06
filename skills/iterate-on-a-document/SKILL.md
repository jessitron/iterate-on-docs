---
name: iterate-on-a-document
description: >-
  Refine a markdown or HTML document with the user by trading turns until they say it is good
  enough. The user edits the file and adds `@AI: <command>` directives — for HTML, by
  clicking elements in the browser — and the agent commits their edits, applies them
  everywhere they fit, and carries out the commands. Use when the user says "iterate on this
  doc", "let's trade turns on this file", or wants to refine a document by editing it themselves.
---

# Iterate on a document

Goal: hand a document back and forth with the user until they say it is good enough, treating
their edits as normative and executing their inline commands.

The loop commits at each turn so every change is legible in git history. Where those commits
go depends on the user's process; `git.md` lists the setups. Every commit and diff below goes
through the one you choose.

For HTML, each **HTML:** mark names a section of `html.md` to do at that point. Markdown needs
nothing more.

Other agents may run this loop on other files in the same repo at the same time. Stay inside
your document: its `@AI:` directives are yours, and an `@AI:` in any other file belongs to
another loop. Commit your file's path alone, and never take another loop's commit for the user's edits.

## Procedure

0. Choose a git setup from `git.md` and begin it. **HTML:** Start. Commit the file.
1. Tell the user to take their turn. Give them the link to the file (every interaction, so they don't have to scroll up looking for it). Make it a `vscode://file/<absolute path>` URL: a bare path or relative markdown link doesn't open from the terminal. Tell them to make any
   edits they like, and to add `@AI: <command>` directives anywhere in the document.
   **HTML:** Hand off.
2. Wait. The user's turn ends when they respond.
3. If the user says "good enough", "move on", or equivalent, stop. **HTML:** End. Then finish
   the git setup.
4. Commit the user's edits as they are, before making any changes.
5. Read the user's edits (`git log -1 -p -- <file>` shows them). Treat each as normative but not
   complete: apply it to every other step or situation in the document where it fits.
6. Commit that generalization.
7. Find every `@AI: <command>` directive in your document. Search that file, never the repo. **HTML:** Find directives.
   Group commands that belong together into batches.
8. For each batch: interpret and execute the commands, remove that batch's directives from the
   document, then commit the result.
9. Summarize the actions you took, in brief. Put every question for the user in the document,
   never in chat alone: chat scrolls away, and the document is where they answer.
10. Go to step 1.

Edit the file in place. Never regenerate it from scratch while directives remain, or the
unresolved ones are lost. **HTML:** Edit, and Tidy before every commit.
