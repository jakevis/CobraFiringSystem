# AI skills

## cobra-library

Teaches an AI assistant to turn a fireworks order sheet (PDF, spreadsheet,
photo, email, pasted text), a wiring plan or a show idea into an import
block for the app's library: one ```` ```json ```` block with an import
document (docs/scene-library.md, "Import"), then a short summary of what is
in it and what was uncertain. Paste the assistant's whole answer into the
app's import screen, or check and load it from a Mac:

```
python3 tools/scenes.py import answer.txt --add              # preview (dry run)
python3 tools/scenes.py import answer.txt --add --yes        # apply to the bridge's library
```

The skill is self-contained: `cobra-library/SKILL.md` holds the format,
the rules and a worked example, and `cobra-library/validate_import.py` is a
standard-library checker an assistant with code execution runs on its own
answer. That checker is also where `tools/scenes.py` gets its validation
rules, so the two cannot drift apart.

## Installing it

Build the zip first (it goes to `dist/`, which is not in git):

```
skills/build.sh                  # writes dist/cobra-library.zip
```

- **Claude apps (claude.ai, desktop, iPad):** code execution must be on
  (Settings > Capabilities). Then Customize > Skills, "+", "Create skill",
  "Upload a skill", and choose `dist/cobra-library.zip`. If the menus have
  moved, check Claude's help for adding a custom skill. Uploaded skills are
  private to the account.
- **Claude Code:** copy the folder: `cp -R skills/cobra-library
  ~/.claude/skills/` (for every project) or into a project's
  `.claude/skills/`.
- **Any other assistant (ChatGPT and others):** paste the contents of
  `cobra-library/SKILL.md` as instructions (custom instructions, a custom
  GPT, a project prompt, or the start of the chat), then hand it the sheet.
  If it can run Python, also give it `validate_import.py`.

## Changing it

The format is the contract in `docs/scene-library.md`; change that first.
After a change, run `python3 tools/scenes.py --selftest` (it runs the
checker over every file in `examples/import/`) and rebuild the zip.
