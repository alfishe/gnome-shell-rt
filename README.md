# gnome-shell-rt

gnome-shell 46 for [mutter-rt](https://github.com/alfishe/mutter-rt)'s split
session, where the GNOME UI runs in a process of its own and mutter-rt's core
composites its frames with the applications' windows on a real-time thread.
The UI's frame clock starts each frame as early as its longest recent frame
needs, so every expensive UI frame adds latency to the frames after it; the
changes here make the shell's frames cheaper and more even. The main user is
[unreal-rdp](https://github.com/alfishe/unreal-rdp), an RDP server whose
sessions run on mutter-rt.

Base: Ubuntu 24.04's `46.0-0ubuntu6~24.04.18` (noble-updates) with Ubuntu's
patches applied, the first commit of branch `realtime`; every later commit is
a change of ours, so `git log` / `git format-patch` from that commit lists
them. A change goes in only when an A/B of two builds shows it better with
no side effect; none has a switch.

| Change | Effect (4K, 60 Hz, overview transitions) |
|---|---|
| St theme node transitions keep their nodes' painting: the next transition from or to the same theme node takes it instead of allocating two offscreens and painting again (the top bar and the Activities button at every opening and closing of the overview) | first frame of a transition p50 12.5 -> 10.8 ms, p90 15.8 -> 13.2 ms; UI frame start to shown p50 about -1.8 ms |
| A pseudo class or class that no selector can tell on a widget restyles nothing: adding or removing it no longer recomputes the style of the widget and all its descendants (the Ubuntu dock's container losing `:overview` at every closing of the overview, which the theme selects on the top bar only: 165 widgets restyled for nothing in the main loop before the closing's first frame) | `Main.overview.hide()` p50 9.9 -> 6.1 ms, p90 16.1 -> 11.3 ms; the closing's first interval shown twice 20 -> 7 in 30 closings (real pipeline, Ubuntu session) |
| A pseudo class or class added to or removed from a widget restyles its subtree, but descendants that no selector naming it can select keep their matched properties instead of matching every selector again (St keeps a node once matched, so this is the first time a subtree enters a state: the Ubuntu dock's container gaining and losing `.overview`, which the theme selects on the dock's background only, matched its 165 widgets again at the first opening and closing of a session) | first opening: `Main.overview.show()` p50 83 -> 50 ms; a late frame at the end of the first closing (23-33 ms) in 5 -> 0 of 8 sessions; 600 widgets restyled cold 179 -> 14 ms |
| A dash item's hidden label is not eased out again: at every closing of the overview every item of the dash (and of the Ubuntu dock's dash) hid its label, about 15 eases in the main loop before the closing's first frame | `Main.overview.hide()` p50 5.6 -> 3.4 ms, p90 10.9 -> 6.5 ms; the closing's first interval shown twice 13 -> 8 in 30 closings (real pipeline, with the restyle skip on) |
| The overview's workspace layout makes no boxed copies per frame of a transition: its preferred size read the work area through a copy, its allocation kept a copy of a copy | at 144 Hz a closing's frame p50 4.5 -> 4.3 ms, p90 5.4 -> 5.0 ms; frames shown twice in the closings 66 -> 43 in 96 (shell-ui test, under load) |
| The overview's controls and a secondary monitor's display keep one workspaces box per state, filled in place, instead of copying the allocation box for each state on every frame of a transition: a closing makes no boxed copies from JS | at 144 Hz a closing's frame p50 4.5 -> 4.4 ms, late frames 52 -> 40; frames shown twice in the closings 41 -> 36 in 96 (shell-ui test, under load) |
| A style change to a theme node that paints the same keeps the widget's paint state instead of making it again (the top bar's `:overview` gives the panel's buttons new nodes at every opening and closing; the quick settings button's background was prerendered through cairo in each transition's first frame) | first frame of a transition p50: opening 10.2 -> 8.9 ms, closing 4.3 -> 3.9 ms (shell-ui test, 1080p) |

`MUTTER_RT_SHELL_DEBUG=transitions` logs the transitions' render hits and
misses, `MUTTER_RT_SHELL_DEBUG=restyle` each pseudo class and class change,
whether it restyled and which descendants took their matched properties; mutter-rt's shell-ui test (`tools/verification/shell-ui`) checks them
when it runs this build as its UI (`UI_SHELL_BUILD=<build dir>` for
`tools/verification/rt-test/run.sh`).

Build as Ubuntu does (`debian/rules`), or as packages that replace the stock
ones one for one: add a changelog entry with a `+rtN` version, empty
`debian/patches/series` (the patches are already applied in this tree) and
run `dpkg-buildpackage -b -uc -us`. mutter-rt's `libmutter-14-dev` of the
installed mutter version is needed to build.

The upstream README follows.

---

# GNOME Shell

GNOME Shell provides core user interface functions for the GNOME desktop,
like switching to windows and launching applications. GNOME Shell takes
advantage of the capabilities of modern graphics hardware and introduces
innovative user interface concepts to provide a visually attractive and
easy to use experience.

All interactions with the project should follow the [Code of Conduct][conduct].

[conduct]: https://conduct.gnome.org/

## Supported versions

Upstream gnome-shell only supports the most recent stable release series,
the previous stable release series, and the current development release
series. Any older stable release series are no longer supported, although
they may still receive backported security updates in long-term support
distributions. Such support is up to the distributions, though.

Please refer to the [schedule] to see when a new version will be released.

[schedule]: https://release.gnome.org/calendar

## Reporting bugs

Bugs should be reported to the [issue tracking system][bug-tracker].

The [GNOME handbook][bug-handbook] has useful information for creating
effective issue reports.

If you are using extensions, please confirm that an issue still happens
without extensions. To properly disable extensions you can use the
[extensions-app] and then restart your session. Disabling extensions
without a restart is not sufficient to rule out extensions as the
cause of a bug. If an issue can only be reproduced with a certain
extension, please file an issue report against that extension first.

Please note that the issue tracker is meant to be used for
actionable issues only.

For support questions, feedback on changes or general discussions,
you can use:

 - the [#gnome-shell matrix room][matrix-room]
 - the `Desktop` category or `shell` tag on [GNOME Discourse][discourse]

[bug-tracker]: https://gitlab.gnome.org/GNOME/gnome-shell/issues
[bug-handbook]: https://handbook.gnome.org/issues/reporting.html
[extensions-app]: https://apps.gnome.org/Extensions
[matrix-room]: https://matrix.to/#/#gnome-shell:gnome.org
[discourse]: https://discourse.gnome.org

## Feature requests

gnome-shell is a core compoment of the GNOME desktop experience.
As such, any changes in behavior or appearance only happen in
accordance with the [GNOME design team][design-team].

For major changes, it is best to start a discussion on [discourse]
and reach out on the [#gnome-design matrix room][design-room],
and only involve the issue tracker once agreement has been reached.

In particular mockups must be approved by the design team to be
considered for implementation.

For enhancements that are limited in scope and well-defined,
it is acceptable to directly open a feature request.

When in doubt, it is better to ask before opening an issue.

[design-team]: https://gitlab.gnome.org/Teams/Design
[discourse]: https://discourse.gnome.org
[design-room]: https://matrix.to/#/#gnome-design:gnome.org

## Contributing

To contribute, open merge requests at https://gitlab.gnome.org/GNOME/gnome-shell.

It can be useful to first look at the [GNOME handbook][mr-handbook].

If a change likely requires discussion beyond code review, it is probably better to
open an issue first, or follow the process for [feature requests](#feature-requests).
Otherwise, creating a separate issue is not required.

The following guidelines will help your change to be successfully merged:

 * Keep the change as small as possible. If you can split it into multiple
   merge requests, please do so.
 * Use multiple commits. This makes it easier to review and helps to diagnose
   bugs in the future.
 * Use clear commit messages following the [conventions][commit-messages].
 * Pay attention to the CI results. Merge requests cannot be merged until the
   CI passes.

[mr-handbook]: https://handbook.gnome.org/development/change-submission.html
[commit-messages]: docs/commit-messages.md

## Documentation

 * [Coding style and conventions for javascript][js-style]
 * [Coding style and conventions for C code][c-style]
 * [The GJS Developer Guide][gjs-guide]
 * [Building and Running][building]
 * [Debugging][debugging]

[js-style]: docs/js-coding-style.md
[c-style]: docs/c-coding-style.md
[gjs-guide]: https://gjs.guide
[building]: docs/building-and-running.md
[debugging]: docs/debugging.md

## API Reference

 * [Meta][meta-docs]: Display server and window manager
 * [St][st-docs]: Shell toolkit
 * [Clutter][clutter-docs]: OpenGL based scene graph
 * [Shell][shell-docs]: Non-ui shell objects and utilities
 * See the [mutter page][mutter-docs] for additional documentation

[st-docs]: <https://gnome.pages.gitlab.gnome.org/gnome-shell/st/>
[shell-docs]: <https://gnome.pages.gitlab.gnome.org/gnome-shell/shell/>
[clutter-docs]: <https://mutter.gnome.org/clutter/>
[meta-docs]: <https://mutter.gnome.org/clutter/>
[mutter-docs]: <https://mutter.gnome.org>

## License

GNOME Shell is distributed under the terms of the GNU General Public License,
version 2 or later. See the [COPYING][license] file for details.

[license]: COPYING
