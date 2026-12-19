import AppKit
import SwiftUI

@main
struct FoldMDApp: App {
    init() {
        // At launch, open a new empty document ready for typing, rather than
        // the file browser that document apps show by default.
        UserDefaults.standard.register(defaults: ["NSShowAppCentricOpenPanelInsteadOfUntitledFile": false])
        // Is there a newer Fold MD? Asked now, then once a day (Updates.swift).
        Task { @MainActor in Updates.shared.start() }
    }

    var body: some Scene {
        // DocumentGroup gives New / Open / Save / Revert / Recents, autosave,
        // and opening files dropped on the Dock icon, all for free.
        DocumentGroup(newDocument: MarkdownDocument()) { file in
            EditorWindow(document: file.$document, fileURL: file.fileURL)
        }
        // New windows open compact: one reading column with some margin.
        .defaultSize(width: 760, height: 680)
        .commands {
            CheckForUpdatesCommand()
            FindCommands()
            CommandGroup(after: .textEditing) {
                Divider()
                // A note to yourself on the selected words (or the paragraph
                // the cursor is in); never published.
                Button("Add Note") {
                    NSApp.sendAction(#selector(FoldTextView.addNoteAction(_:)), to: nil, from: nil)
                }
                .keyboardShortcut("n", modifiers: [.command, .shift])
            }
            CommandGroup(after: .toolbar) {
                TypewriterScrollingToggle()
                Divider()
                TextSizeMenu()
                Divider()
                AppearanceMenu()
            }
        }
        // What you've published from this Mac (Activity.swift): Window ▸ Activity.
        Window("Activity", id: "activity") {
            ActivityWindow()
        }
        .defaultSize(width: 620, height: 440)
    }
}

/// Edit ▸ Find: wires standard macOS Find & Replace shortcuts to NSTextView's
/// native find bar (usesFindBar = true in SourceEditor.swift). When focus is
/// elsewhere in an editor window (the sheet, sidebar, or page), routes straight
/// to the document's text view so ⌘F never beeps.
private struct FindCommands: Commands {
    var body: some Commands {
        CommandGroup(after: .textEditing) {
            Divider()
            Menu("Find") {
                Button("Find…") { send(.showFindInterface) }
                    .keyboardShortcut("f", modifiers: .command)
                Button("Find and Replace…") { send(.showReplaceInterface) }
                    .keyboardShortcut("f", modifiers: [.command, .option])
                Button("Find Next") { send(.nextMatch) }
                    .keyboardShortcut("g", modifiers: .command)
                Button("Find Previous") { send(.previousMatch) }
                    .keyboardShortcut("g", modifiers: [.command, .shift])
                Divider()
                Button("Use Selection for Find") { send(.setSearchString) }
                    .keyboardShortcut("e", modifiers: .command)
                Button("Jump to Selection") { jumpToSelection() }
                    .keyboardShortcut("j", modifiers: .command)
            }
        }
    }

    @MainActor
    private func send(_ action: NSTextFinder.Action) {
        let item = NSMenuItem()
        item.tag = action.rawValue
        if NSApp.sendAction(#selector(NSTextView.performFindPanelAction(_:)), to: nil, from: item) { return }
        guard let textView = keyEditorTextView() else { return }
        textView.window?.makeFirstResponder(textView)
        textView.performFindPanelAction(item)
    }

    @MainActor
    private func jumpToSelection() {
        if NSApp.sendAction(#selector(NSResponder.centerSelectionInVisibleArea(_:)), to: nil, from: nil) { return }
        keyEditorTextView()?.centerSelectionInVisibleArea(nil)
    }

    @MainActor
    private func keyEditorTextView() -> FoldTextView? {
        func find(in view: NSView) -> FoldTextView? {
            if let textView = view as? FoldTextView { return textView }
            return view.subviews.lazy.compactMap(find(in:)).first
        }
        return NSApp.keyWindow?.contentView.flatMap(find(in:))
    }
}
