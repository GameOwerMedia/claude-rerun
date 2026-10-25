# Security policy

rerun runs locally. It reads Claude Code transcripts and the process list, writes only inside its registry directory (`RERUN_HOME`), and starts terminals that run `claude --resume`. It has no network access and no dependencies.

Please report a vulnerability privately through GitHub's "Report a vulnerability" button on the repository's Security tab, not in a public issue. Include the version, your operating system and steps to reproduce. You can expect a first reply within a week.

Supported versions: the latest release.
