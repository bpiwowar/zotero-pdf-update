attachment-description = { $title } — added { $date } — { $count ->
    [one] 1 annotation
   *[other] { $count } annotations
}
dialog-title = Transfer Annotations
dialog-source = From (old version)
dialog-target = To (new version)
dialog-mode = Mode
dialog-mode-move = Move the annotations (keeps them in notes, links, sync)
dialog-mode-copy = Copy the annotations (the old PDF keeps its own)
dialog-update-notes = Update notes quoting these annotations
dialog-tag-uncertain = Tag annotations that need a review
dialog-clear-target = Remove the annotations of the new version first (dev)
dialog-help = Highlights are moved to the same text in the new version; images, ink and notes are placed using the surrounding words. Annotations whose location is uncertain get a "pdf-update:fuzzy", "pdf-update:weak" or "pdf-update:unmatched" tag.
dialog-run = Transfer
dialog-cancel = Cancel
error-same-attachment = Please choose two different attachments.
progress-start = Starting…
progress-error = Transfer failed
clear-confirm = Remove the { $count } annotation(s) of “{ $title }”? This cannot be undone.
clear-done = Removed { $count } annotation(s)
status-exact = Exact
status-fuzzy = Approximate
status-weak = Uncertain
status-unmatched = Not found
status-skipped = Skipped
report-title = Annotation Transfer Report
report-summary = { $count } annotation(s) processed, { $notes } note(s) updated.
report-removed = { $count } annotation(s) were first removed from the new version.
report-status = Status
report-type = Type
report-page = Page
report-text = Text
report-open = Open New Version
report-close = Close
report-old = Old:
report-new = New:
