---
version: alpha
name: Orca Asana editor
description: Asana-inspired design guidance for Orca's read-only project and task editor.
colors:
  primary: "{colors.light.primary}"
  brand-accent: "#F06A6A"
  light:
    primary: "#4573D2"
    chrome: "#F6F6F5"
    surface: "#FFFFFF"
    detail-surface: "#FCFCFB"
    text: "#222224"
    success: "#18754E"
    warning: "#805600"
    danger: "#C92F54"
  dark:
    primary: "#A4CAFE"
    chrome: "#1E1E20"
    surface: "#222224"
    detail-surface: "#262628"
    text: "#EDEDEE"
    success: "#5DA283"
    warning: "#F1BD6C"
    danger: "#F06A6A"
typography:
  project-title:
    fontFamily: system-ui
    fontSize: 19px
    fontWeight: 650
    lineHeight: 1.25
  task-title:
    fontFamily: system-ui
    fontSize: 20px
    fontWeight: 650
    lineHeight: 1.3
  section-title:
    fontFamily: system-ui
    fontSize: 13px
    fontWeight: 650
    lineHeight: 1.4
  body:
    fontFamily: system-ui
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.5
  metadata:
    fontFamily: system-ui
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.4
rounded:
  control: 6px
  avatar: 9999px
spacing:
  icon-gap: 4px
  control-gap: 8px
  compact-gutter: 12px
  pane-gutter: 16px
  section-gap: 24px
  task-row-min: 36px
---

# Asana editor design

## Overview

The center editor and Orca right sidebar are read-only surfaces for finding a project, scanning its tasks, and reading one task in context. The center editor keeps the task list visible while the project selector is open. The sidebar shows the selected task. When there is no selection in the current workspace, center a single button that opens or focuses its Asana editor.

Use Asana's desktop product as the reference for the two-row project header, filled active view, flat task rows, and task-detail hierarchy. Apply the community iOS spec's circular completion marks and muted field chips. Panoptisana provides a working example of concise navigation and aligned task metadata across the list and detail views. The tokens above describe the plugin's light and dark palettes.

- [Asana Help Center desktop list and task pane](https://help.asana.com/s/article/navigating-asana)
- [Asana Help Center subtask hierarchy](https://help.asana.com/s/article/subtasks?language=en_US)
- [Asana Design Systems team on design tokens](https://www.youtube.com/watch?v=ylDed18OVdY)
- [Community Asana iOS DESIGN.md](https://raw.githubusercontent.com/borysttk/awesome-DESIGN-md/main/design-md/productivity/asana/DESIGN.md)
- [Panoptisana implementation](https://github.com/avanrossum/panoptisana) and [product screenshots](https://mipyip.com/products/panoptisana/)

## Colors

The center editor and Orca sidebar share a light and dark palette. Use distinct surfaces for navigation, task lists, and details. Use a tinted background for the current row and a distinct keyboard focus ring. Reserve stronger color for status, due dates, project icons, and data-backed field values. Pair status colors with a glyph or readable label, and check text and focus contrast in both themes.

## Typography

Use the system font with platform fallbacks for Latin and CJK text. Keep project and task titles prominent enough to establish context. Use compact column labels, assignees, dates, and counts. Let long task names wrap when the pane narrows. Use normal sentence case and tabular numerals where dates or counts align in a column.

## Layout

| Pane | Content and behavior |
| --- | --- |
| Center | Place the project title beside Asana in the top bar. Open the searchable project dropdown with the chevron beside the title. Highlight the active project in its original order. Give the active `Mine / All` view a tinted fill, and place task search beside the views when space allows. Group flat task rows under section headings and align the task, assignee, and due-date columns. |
| Right | Open the selected task in Orca's right sidebar and keep the list in place. Use a sticky toolbar with a read-only completion badge and actions. Below it, show the wrapping title, primary fields, a grid of additional fields, description, subtasks, attachments, and activity. Show the editor button after the task closes. |

Use the task list's available width to decide when to compact secondary columns. If the native sidebar is unavailable, use the editor's own resizable inspector, which replaces the task list at narrow widths.

## Elevation & Depth

Use flat surfaces with subtle dividers. A tint indicates the selected task and a quiet surface separates the inspector from the list. Keep the list as continuous rows and properties as a compact key/value group. Save elevation for temporary overlays such as menus and dialogs.

## Shapes

Use small radii for controls, inputs, and project icons. Use circles for avatars and completion indicators. Use softly tinted labels for meaningful custom field values while keeping list rows flat.

## Motion & Micro-interaction

Apply hover and focus feedback locally. Divider movement should track the pointer immediately. Keep the list's scroll and selection steady when browsing details, and restore focus to the task row when details close. Keep loading feedback in the area it affects and respect reduced-motion preferences.

## Voice & Content Strategy

Reuse the plugin's localized labels, including `Mine`, `All`, and `Open in Asana`. Keep task content in the form supplied by Asana. Keep controls tied to available actions in this read-only plugin. Show a completion glyph as status and the existing external action as the route to edit in Asana.

## Components

- **Task row.** Lead with a completion indicator and task name. Align assignee and due date with the rest of the section. Use a separate chevron for expanding subtasks, with a count beside the title when available. Indent children under their parent. Opening a row keeps the list in place.
- **Task inspector.** Keep the close control visible and show a parent link above a subtask's title. Place assignee, due date, and project near the title. Group secondary fields, then let the description and subtasks use the full reading width. Show attachments and activity beneath the task content.
- **Project navigation.** Use a consistent icon size, a quiet hover, and a clear current-project state. Align the edge of the search field with the project rows.
- **Connection settings.** Keep the form centered in the editor and fit it to the sidebar width. Show whether a token is saved beside the page title. Put feedback under the token field and place the primary Save token action on the opposite side of the footer from Disconnect.

## Do's and Don'ts

- Verify light and dark themes with wide and narrow panes, long names, a task with nested subtasks, and a task with attachments and activity.
- Check that switching projects preserves the order and scroll position of the project results. Close the inspector to verify task-row focus and list scroll. Reopen the editor to verify that the saved widths restore.
- Avoid marketing type sizes, mobile floating actions, decorative cards for individual rows, and controls that imply unsupported edits.
