attachment-description = { $title } — added { $date } — { $count ->
    [one] 1 annotation
   *[other] { $count } annotations
}
dialog-title = Transfer Annotations
dialog-source = From (old version)
dialog-target = To (new version)
dialog-mode = Mode
dialog-mode-move = Move the annotations (keeps them in notes, links, sync)
dialog-mode-keep = Move the annotations, keeping a copy on the old version
dialog-mode-copy = Copy the annotations (the old PDF keeps its own)
dialog-update-notes = Update notes quoting these annotations
dialog-tag-uncertain = Tag annotations that need a review
dialog-clear-target = Remove the annotations of the new version first (dev)
dialog-help = The annotations are first located in the new version; you can then review, validate or discard each of them before anything is saved. Highlights are moved to the same text in the new version; images, ink and notes are placed using the surrounding words. Annotations whose location is uncertain get a "pdf-update:fuzzy", "pdf-update:weak" or "pdf-update:unmatched" tag.
dialog-run = Locate Annotations…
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
report-old = Old:
report-new = New:
progress-saving = Saving…
progress-done = { $transferred } annotation(s) transferred, { $discarded } discarded, { $notes } note(s) updated{ $kept ->
    [0] {""}
   *[other] , { $kept } copies kept on the old version
}
review-title = Review the Annotation Transfer
review-intro = { $count } annotation(s) located in the new version. Nothing has been saved yet: check the uncertain ones and choose, for each, to validate it (transferred without review tag), keep it for review (transferred and tagged) or discard it ({ $mode ->
    [copy] it is not copied
   *[other] it stays on the old version
}).
review-validate-all = Validate All
review-review-uncertain = Mark Uncertain for Review
review-discard-unmatched = Discard Not Found
review-apply = Apply
review-apply-open = Apply and Open
decision-validate = ✓ Validate
decision-review = ? Needs review
decision-discard = ✗ Discard
report-decision = Decision
report-status = Status
report-page = Page
report-text = Text
