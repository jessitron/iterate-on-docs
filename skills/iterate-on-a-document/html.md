# HTML steps

The loop in `SKILL.md` names six moments where HTML needs more. Paths here resolve from this
skill's base directory. The tool is html-revisor; it needs Node 20 or later and nothing else.

While you're writing an HTML document, here are some tips:

- put a <section> tag around each section, with a heading and paragraphs etc inside. Then html-revisor lets people edit at the section level as well.
- Draw diagrams in SVG. People can edit the labels, and they can add directives to each shape or the diagram as a whole.

## Start

Run in the background: `../../html-revisor/run <file> --port 0` (without bash,
`node ../../html-revisor/server.mjs` with the same arguments). It formats the file
(the same as Tidy, below) and prints `html-revisor: <page URL> serving <dir>`. The commit that
follows holds the formatting, so later diffs show only the user's changes. If formatting fails,
the server exits 1 with `<file>: <problem>` on stderr; fix that and start it again.

The server prints announcements to stdout on each change by the user. You can read that as a source of user action.

## Hand off

Give the user the page URL instead of the file path. If you changed just one section, link them
to that section: `<page URL>#<its id>`. Give the section an `id` if it has none. Tell them to reload the page. It
opens in directive mode: a click on a block, a link, an image, or part of an SVG opens the box
for a directive. `⌘>` moves out to what holds the element, and `⌘<` back in. The box's
`Edit ⌘\` goes to edit mode on that element: they edit its text where it sits, `⌘/` switches
it to its markdown and back, and `⌘\` (or the tag's `✎ ⌘\`) goes back to directive mode.
Their directives and edits save into the file. They can also edit the file by hand.

## Tidy

Run `node ../../html-revisor/formatter.mjs <file>` before every commit. It rewrites the file into
the formatting the server applies on each page load, so formatting lands in the commit that
caused it and never reads as the user's next edit. It also writes element IDs: `data-hrv="<n>"`
on each element the user can pick, and `data-hrv-next` on `<html>`. The first run on a page is
one noisy diff. It prints nothing when all is well. If it exits nonzero, fix what it prints on
stderr and run it again.

## Edit

Leave `data-hrv` and `data-hrv-next` attributes alone: don't change, copy, or remove them. A new
element needs none; the formatter gives it one. An open browser tab saves by these IDs.

On an element with interaction of its own, like a widget your script drives or a link to another internal document, add the HTML
attribute `data-no-revise` to its tag: `<div data-no-revise>`. That element and all inside it
can't be picked for a directive, and clicks there go to the page.

To ask the user for answers, write a form with plain fields: `<input>`, `<textarea>`, `<select>`,
checkboxes, radios. Each change saves into the file: `checked` on a checkbox or radio, `value` on
an input, a textarea's text, `selected` on an option. Each also prints an announcement on the
server's stdout. Read the answers from stdout, the HTML file, or `git diff`. Set starting values as in HTML. The
form needs no `action` and no submit button.

Keep a field's `<label>` to a few words that name the choice. A click on a label goes to its
field, so its words can't be edited or take a directive. Put any explanation in its own element
after the label: `<label><input type="checkbox"> Postgres</label> <span>We run it already.</span>`

When the user should edit a group of elements as one piece, such as one person's part of a
page, wrap the group in a `<section>` and give the section padding and a border:
`section section { border: 1px solid; border-radius: 8px; padding: 16px 20px; }`. A click on
an element picks the innermost scope, so a section with no padding of its own is hard to pick
(`⌘>` steps out to it from inside).
Its padding is empty space that belongs only to the section.

## Find directives

Run `grep -n '<!-- *@AI:' <file>`. A page that talks about directives holds the bare `@AI:` in
its text, so grep for the HTML comment form. Each directive is about the element that contains
it as its first child — or, just before a void or raw-text element, about that next element.

## End

Stop the server. Then run `node ../../html-revisor/cleanup.mjs <file>`. It takes out what the
tool left in the page: directives and the element IDs (`data-hrv`, `data-hrv-next`), formatting
kept. It prints each directive it removed as `<file>: <text>`; tell the user about those, since
saying "good enough" left them unaddressed. Commit the result. The next iteration on the page
hands out IDs afresh, so two iterations on one page don't collide.

## Report bugs

If the server crashes or the user complains about it, write down the moment, the page shape that
caused it, and the commit named in `../../html-revisor/VENDORED.md`. Leave the user's document
out.

If `~/code/jessitron/html-revisor` exists, add that as a yak there, and file no GitHub issue:
`(cd ~/code/jessitron/html-revisor && yx add "<what broke>" --context "<the report>")`.

Otherwise, offer to file it at https://github.com/jessitron/html-revisor/issues.
