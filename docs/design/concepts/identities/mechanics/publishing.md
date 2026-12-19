# Identity mechanics: the broker and publisher

## Tokens

| Step | GitHub | Gitea |
|---|---|---|
| Stored | App private key | Bot token |
| Used | Sign a short JWT, ask for an installation token limited to one repository and the permissions for this action | The bot token itself |
| Lasts | Up to 1 hour; dropped after the action | Until rotated |

Keys are podman secrets readable only by the orchestrator container. They are never in an environment variable, the database or a log.

## Publishing a change

1. Take the patch from the run. Ignore everything else in its container, including `.git`.
2. Apply it to the publisher's own clean clone at the recorded base commit, with hooks off and no repository git config.
3. Check it: refused paths, secrets, the Claude token, symlinks, file sizes, total size.
4. Run the verify phase on the result.
5. Commit as the coder, with trailers for the run and the approving person.
6. Write the intended action to the database, then push `forge/<issue>-<slug>` and open or update the pull request.
7. Record the link.

After a crash between 6 and 7, the publisher looks for the branch, or for the run id in an existing comment, before trying again.

## Refused paths

`.github/`, `.gitea/`, `.claude/`, `CLAUDE.md`, `CODEOWNERS`, `.env*`, `.npmrc`, and the repository's Forge configuration. A repository can add more; removing one needs the owner. An item that needs such a change is escalated.

## Publishing a review or QA result

The check is posted to the exact commit that was read. If the branch has moved on, the result is recorded but not posted. Text from a run is length-limited, and mentions are neutralised so a comment can't notify people or trigger another bot.

## Registering the Apps

GitHub lets an App be described in a manifest, so each role's permissions are kept in this repository. The owner opens a link and confirms, and the key is saved on their computer. At deployment the keys become podman secrets on the NAS and the local copies are deleted.
