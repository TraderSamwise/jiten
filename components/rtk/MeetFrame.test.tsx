// @vitest-environment jsdom

/**
 * The Meet step's one fragile mechanism: MnemonicEditor reads `initialValue`
 * once, so a regenerate has to replace the text by remounting the editor. That
 * must happen when a NEW story lands and never while one is merely on its way —
 * otherwise a regenerate throws away the tweaks the learner just made.
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MeetFrame } from "@/components/rtk/MeetFrame";
import type { GenerationState } from "@/hooks/useMnemonicGeneration";
import type { CourseFrame } from "@/lib/rtk-course";

const openURL = vi.hoisted(() => vi.fn(async (_url: string) => {}));
vi.mock("react-native", () => ({
  Linking: { openURL },
  ActivityIndicator: () => <span>loading</span>,
  // className comes through: whether an action is the weighted one on the screen
  // is the difference between a button and a line of small print.
  Pressable: ({
    children,
    onPress,
    disabled,
    className,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    className?: string;
  }) => (
    <button onClick={onPress} disabled={disabled} className={className}>
      {children}
    </button>
  ),
  // The keyword override lives entirely in these three props; a mock that drops
  // them leaves the whole path untested.
  TextInput: ({
    value,
    onChangeText,
    onSubmitEditing,
    onBlur,
    editable,
  }: {
    value?: string;
    onChangeText?: (t: string) => void;
    onSubmitEditing?: () => void;
    onBlur?: () => void;
    editable?: boolean;
  }) => (
    <input
      readOnly={editable === false}
      aria-label="keyword"
      value={value ?? ""}
      onChange={(e) => onChangeText?.(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") onSubmitEditing?.();
      }}
      onBlur={() => onBlur?.()}
    />
  ),
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  useWindowDimensions: () => ({ width: 400, height: 800 }),
  Platform: { OS: "ios" },
}));

vi.mock("@/components/ui/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock("@/components/PrimitiveChips", () => ({ PrimitiveChips: () => <span>CHIPS</span> }));
vi.mock("@/components/MnemonicText", () => ({
  MnemonicText: ({ mnemonic }: { mnemonic?: string | null }) => <span>SHOWN:{mnemonic}</span>,
}));

// Each mount reports a fresh instance id, which is how a remount is detected.
let mounts = 0;
vi.mock("@/components/MnemonicEditor", () => ({
  MnemonicEditor: ({
    initialValue,
    onSave,
    onCancel,
    saving,
  }: {
    initialValue: string;
    onSave: (text: string) => void;
    onCancel: () => void;
    saving?: boolean;
  }) => {
    const id = React.useMemo(() => ++mounts, []);
    return (
      <span>
        <span>{`EDITOR#${id}:${initialValue}`}</span>
        <button onClick={() => onSave("typed")}>{saving ? "Saving..." : "Save"}</button>
        <button onClick={onCancel}>Cancel</button>
      </span>
    );
  },
}));

afterEach(cleanup);

const frame: CourseFrame = { literal: "親", index: 1621, keyword: "parent", lesson: 39 };

const nothing: GenerationState = {
  literal: null,
  story: null,
  attempt: 0,
  loading: false,
  message: null,
};

function meet(
  generation: GenerationState,
  story: string | null = null,
  glyphOrigin: string | null = null,
) {
  return (
    <MeetFrame
      frame={frame}
      primitives={[]}
      keyword={null}
      glyphOrigin={glyphOrigin}
      story={story}
      generation={generation}
      canGenerate
      onGenerate={() => {}}
      onSave={() => {}}
      onKeyword={async () => {}}
      onKeep={() => {}}
      onSkip={() => {}}
    />
  );
}
const view = (...props: Parameters<typeof meet>) => render(meet(...props));

function editor(): string | null {
  // The innermost span, so the mock's Cancel button is not part of the text.
  const node = screen.queryByText(/^EDITOR#/, { selector: "span" });
  return node?.textContent ?? null;
}

describe("meeting a frame", () => {
  it("offers the choice before anything is generated", () => {
    view(nothing);
    expect(screen.getByText("Write a story")).toBeTruthy();
    expect(screen.getByText("Generate")).toBeTruthy();
    expect(screen.getByText("Skip for now")).toBeTruthy();
    expect(editor()).toBeNull();
  });

  it.each([
    ["with parts", [{ primitiveId: 1, glyph: "見", keyword: "see" }], "the parts"],
    ["without parts", [], "the shape of the kanji"],
  ])("says what a story is for, of a kanji %s, until there is one", (_, primitives, what) => {
    const parts = primitives as unknown as React.ComponentProps<typeof MeetFrame>["primitives"];
    const page = (canGenerate: boolean, story: string | null) => (
      <MeetFrame
        {...{ frame, story, canGenerate, primitives: parts, keyword: null, generation: nothing }}
        {...{ onGenerate() {}, onSave() {}, onKeep() {}, onSkip() {} }}
        onKeyword={async () => {}}
      />
    );
    const says = () => screen.queryByText(/^Make up a short story/)?.textContent;
    // Nobody knows yet whether it has any.
    const { rerender } = render(page(false, null));
    expect(says()).toBeUndefined();
    rerender(page(true, null));
    expect(says()).toContain(`ties ${what} to “`);
    rerender(page(true, "a [tree] stands"));
    expect(says()).toBeUndefined();
  });

  it("shows a story it already has, and offers to move on", () => {
    view(nothing, "a [tree] stands");
    expect(screen.getByText("SHOWN:a [tree] stands")).toBeTruthy();
    expect(screen.getByText("Edit it")).toBeTruthy();
    expect(screen.getByText("Next kanji")).toBeTruthy();
  });

  it("opens the editor on a generated story", () => {
    view({ literal: "親", story: "the needle", attempt: 1, loading: false, message: null });
    expect(editor()).toBe("EDITOR#1:the needle");
  });

  it("ignores a story generated for another frame", () => {
    view({ literal: "何", story: "elsewhere", attempt: 1, loading: false, message: null });
    expect(editor()).toBeNull();
  });
});

describe("the first generate", () => {
  it("waits with a spinner rather than an empty editor", () => {
    view({ literal: "親", story: null, attempt: 0, loading: true, message: null });
    expect(editor()).toBeNull();
    expect(screen.getByText("Writing a story…")).toBeTruthy();
  });
});

describe("regenerating", () => {
  it("keeps the same editor while the next story is on its way", () => {
    const ready: GenerationState = {
      literal: "親",
      story: "the needle",
      attempt: 1,
      loading: false,
      message: null,
    };
    const { rerender } = view(ready);
    const first = editor();

    // What a regenerate looks like mid-flight: same story, loading.
    rerender(
      <MeetFrame
        frame={frame}
        primitives={[]}
        keyword={null}
        story={null}
        generation={{ ...ready, loading: true }}
        canGenerate
        onGenerate={() => {}}
        onSave={() => {}}
        onKeyword={async () => {}}
        onKeep={() => {}}
        onSkip={() => {}}
      />,
    );
    expect(editor()).toBe(first);
  });

  it("keeps the same editor when the regenerate is refused", () => {
    const ready: GenerationState = {
      literal: "親",
      story: "the needle",
      attempt: 1,
      loading: false,
      message: null,
    };
    const { rerender } = view(ready);
    const first = editor();

    rerender(
      <MeetFrame
        frame={frame}
        primitives={[]}
        keyword={null}
        story={null}
        generation={{ ...ready, message: "Daily AI quota reached." }}
        canGenerate
        onGenerate={() => {}}
        onSave={() => {}}
        onKeyword={async () => {}}
        onKeep={() => {}}
        onSkip={() => {}}
      />,
    );
    expect(editor()).toBe(first);
  });

  it("replaces the editor when a new story lands", () => {
    const ready: GenerationState = {
      literal: "親",
      story: "the needle",
      attempt: 1,
      loading: false,
      message: null,
    };
    const { rerender } = view(ready);
    const first = editor();

    rerender(
      <MeetFrame
        frame={frame}
        primitives={[]}
        keyword={null}
        story={null}
        generation={{ ...ready, story: "a second story", attempt: 2 }}
        canGenerate
        onGenerate={() => {}}
        onSave={() => {}}
        onKeyword={async () => {}}
        onKeep={() => {}}
        onSkip={() => {}}
      />,
    );
    expect(editor()).not.toBe(first);
    expect(editor()).toContain("a second story");
  });
});

describe("the keyword", () => {
  const field = () => screen.getByLabelText("keyword");

  it("shows Heisig's until the learner sets their own", () => {
    view(nothing);
    expect(screen.getByText("parent")).toBeTruthy();
    cleanup();
    render(
      <MeetFrame
        frame={frame}
        primitives={[]}
        keyword="folks"
        story={null}
        generation={nothing}
        canGenerate
        onGenerate={() => {}}
        onSave={() => {}}
        onKeyword={async () => {}}
        onKeep={() => {}}
        onSkip={() => {}}
      />,
    );
    expect(screen.getByText("folks")).toBeTruthy();
  });

  it("saves what was typed on Enter", () => {
    const onKeyword = vi.fn();
    render(
      <MeetFrame
        frame={frame}
        primitives={[]}
        keyword={null}
        story={null}
        generation={nothing}
        canGenerate
        onGenerate={() => {}}
        onSave={() => {}}
        onKeyword={onKeyword}
        onKeep={() => {}}
        onSkip={() => {}}
      />,
    );
    fireEvent.click(screen.getByText("parent"));
    fireEvent.change(field(), { target: { value: "folks" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(onKeyword).toHaveBeenCalledWith("folks");
  });

  it("saves it on blur too, rather than discarding it", () => {
    const onKeyword = vi.fn();
    render(
      <MeetFrame
        frame={frame}
        primitives={[]}
        keyword={null}
        story={null}
        generation={nothing}
        canGenerate
        onGenerate={() => {}}
        onSave={() => {}}
        onKeyword={onKeyword}
        onKeep={() => {}}
        onSkip={() => {}}
      />,
    );
    fireEvent.click(screen.getByText("parent"));
    fireEvent.change(field(), { target: { value: "kin" } });
    fireEvent.blur(field());
    expect(onKeyword).toHaveBeenCalledWith("kin");
  });
});

describe("after cancelling", () => {
  it("reopens the editor when Generate is tapped again", () => {
    const ready: GenerationState = {
      literal: "親",
      story: "the needle",
      attempt: 1,
      loading: false,
      message: null,
    };
    view(ready);
    expect(editor()).toBeTruthy();

    // MnemonicEditor owns Cancel; this stands in for it.
    fireEvent.click(screen.getByText("Cancel"));
    expect(editor()).toBeNull();

    fireEvent.click(screen.getByText("Generate"));
    expect(editor()).toBeTruthy();
  });
});

describe("a refused regenerate", () => {
  it("says so while the editor is still open", () => {
    view({
      literal: "親",
      story: "the needle",
      attempt: 1,
      loading: false,
      message: "Daily AI quota reached.",
    });
    expect(editor()).toBeTruthy();
    expect(screen.getByText("Daily AI quota reached.")).toBeTruthy();
  });
});

describe("reporting a story to support", () => {
  const link = () => screen.queryByText(/^Report this answer to/);
  const written: GenerationState = {
    ...nothing,
    literal: "親",
    story: "A [tree] sees.",
    attempt: 1,
  };

  it("opens a mail with the kanji, its keyword and the story of the AI", () => {
    view(written);
    fireEvent.click(link()!);
    const body = new URL(openURL.mock.calls[0][0]).searchParams.get("body");
    expect(body).toMatch(/About: 親 \(parent\)\n\nA \[tree\] sees\.$/);
  });

  it("is offered again once the AI is writing another, and for that one", () => {
    const { rerender } = view(written);
    rerender(meet({ ...written, loading: true }));
    expect(link()).not.toBeNull();
    rerender(meet({ ...written, story: "Another.", attempt: 2 }));
    openURL.mockClear();
    fireEvent.click(link()!);
    expect(openURL.mock.calls[0][0]).toContain("Another.");
  });

  it("is not offered for what the learner writes, or had saved", () => {
    view(nothing, "my own");
    expect(link()).toBeNull();
    fireEvent.click(screen.getByText("Edit it"));
    expect(screen.getByText(/EDITOR.*my own/)).toBeTruthy();
    expect(link()).toBeNull();
  });
});

describe("a story landing while the learner is writing their own", () => {
  const props = (generation: GenerationState) => ({
    frame,
    primitives: [],
    keyword: null,
    story: null,
    generation,
    canGenerate: true,
    onGenerate: () => {},
    onSave: () => {},
    onKeyword: async () => {},
    onKeep: () => {},
    onSkip: () => {},
  });

  it("does not replace it", () => {
    const loading: GenerationState = {
      literal: "親",
      story: null,
      attempt: 0,
      loading: true,
      message: null,
    };
    const { rerender } = render(<MeetFrame {...props(loading)} />);

    // They tapped Generate, then opened the editor themselves while it ran.
    fireEvent.click(screen.getByText("Write a story"));
    const theirs = editor();

    rerender(
      <MeetFrame
        {...props({
          literal: "親",
          story: "the machine's",
          attempt: 1,
          loading: false,
          message: null,
        })}
      />,
    );
    // The editor is not re-seeded with the machine's story, so whatever they
    // typed is still what is in front of them.
    expect(editor()).toBe(theirs);
    // Not even while they wait for another, once they ask for one.
    fireEvent.click(screen.getByText("Regenerate"));
    expect(editor()).toBe(theirs);
    const later = { literal: "親", story: "the next", attempt: 2, loading: false, message: null };
    rerender(<MeetFrame {...props(later)} />);
    expect(editor()).toContain("the next");
  });

  it("nor when they had asked for another before they began their own", () => {
    const ready = { literal: "親", story: "the first", attempt: 1, loading: false, message: null };
    const { rerender } = render(<MeetFrame {...props(ready)} />);
    fireEvent.click(screen.getByText("Regenerate"));
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.click(screen.getByText("Write a story"));
    const theirs = editor();
    rerender(<MeetFrame {...props({ ...ready, story: "the second", attempt: 2 })} />);
    expect(editor()).toBe(theirs);
  });

  it("shows it when they ask for one after closing their own", () => {
    const { rerender } = render(<MeetFrame {...props(nothing)} />);
    fireEvent.click(screen.getByText("Write a story"));
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.click(screen.getByText("Generate"));
    expect(editor()).toBeNull();
    const story = { literal: "親", story: "the needle", attempt: 1, loading: false, message: null };
    rerender(<MeetFrame {...props(story)} />);
    expect(editor()).toContain("the needle");
  });

  it("does replace it when they ask for a regenerate", () => {
    const ready: GenerationState = {
      literal: "親",
      story: "the first",
      attempt: 1,
      loading: false,
      message: null,
    };
    const { rerender } = render(<MeetFrame {...props(ready)} />);
    const first = editor();

    fireEvent.click(screen.getByText("Regenerate"));
    rerender(<MeetFrame {...props({ ...ready, story: "the second", attempt: 2 })} />);
    expect(editor()).not.toBe(first);
    expect(editor()).toContain("the second");
  });
});

describe("without the strokes tier", () => {
  it("waits while the parts are still coming, and says so", () => {
    render(
      <MeetFrame
        frame={frame}
        primitives={[]}
        keyword={null}
        story={null}
        generation={nothing}
        canGenerate={false}
        onGenerate={() => {}}
        onSave={() => {}}
        onKeyword={async () => {}}
        onKeep={() => {}}
        onSkip={() => {}}
      />,
    );
    expect(screen.getByText("its parts are loading…")).toBeTruthy();
    expect(screen.getByText("Generate").closest("button")?.disabled).toBe(true);
  });
});

describe("where the character comes from", () => {
  it("offers the real history beside the parts", () => {
    view(nothing, null, "Phono-semantic compound: phonetic 辛 + semantic 見 (see).");
    expect(screen.getByText("Where it comes from")).toBeTruthy();
    expect(screen.getByText(/phonetic 辛/)).toBeTruthy();
  });

  it("says nothing when the dictionary has none", () => {
    // Most devices, until the prose arrives with dict base v25.
    view(nothing);
    expect(screen.queryByText("Where it comes from")).toBeNull();
  });
});

describe("moving on", () => {
  /** The button that carries the label, not the <span> inside it. */
  function control(label: string): HTMLButtonElement {
    const button = screen.getByText(label).closest("button");
    if (!button) throw new Error(`${label} is not a button`);
    return button as HTMLButtonElement;
  }

  it("makes Next kanji the weighted action once there is a story", () => {
    // It used to be a line of muted text under two real buttons — the action
    // taken on every single frame, dressed as a footnote.
    view(nothing, "a [tree] stands");
    expect(control("Next kanji").className).toContain("bg-primary");
    expect(control("Generate").className).not.toContain("bg-primary");
  });

  it("still offers Skip as a button, with Generate leading", () => {
    view(nothing);
    expect(control("Skip for now").className).toContain("border");
    expect(control("Generate").className).toContain("bg-primary");
  });
});

describe("while the story is being saved", () => {
  const field = () => screen.getByLabelText<HTMLInputElement>("keyword");
  const ready = { literal: "親", story: "the needle", attempt: 1, loading: false, message: null };
  const page = (saving: boolean, onKeyword = vi.fn(), onSave = vi.fn()) => (
    <MeetFrame
      frame={frame}
      primitives={[]}
      keyword={null}
      story={null}
      generation={ready}
      canGenerate
      onGenerate={() => {}}
      onSave={onSave}
      saving={saving}
      onKeyword={onKeyword}
      onKeep={() => {}}
      onSkip={() => {}}
    />
  );
  const isDisabled = (label: string) =>
    screen.getByText(label).closest<HTMLButtonElement>("button")!.disabled;

  it("takes no other text, as the page is about to move on", () => {
    const { rerender } = render(page(false));
    expect([isDisabled("parent"), isDisabled("Regenerate")]).toEqual([false, false]);
    rerender(page(true));
    expect(screen.getByText("Saving...")).toBeTruthy();
    expect([isDisabled("parent"), isDisabled("Regenerate")]).toEqual([true, true]);
  });

  it("hands over the keyword still in its field, and keeps it there", () => {
    const [onKeyword, onSave] = [vi.fn(), vi.fn()];
    const { rerender } = render(page(false, onKeyword, onSave));
    fireEvent.click(screen.getByText("parent"));
    fireEvent.change(field(), { target: { value: "folks" } });
    // On a phone the tap does not take the focus from the field.
    fireEvent.click(screen.getByText("Save"));
    expect(onSave).toHaveBeenCalledExactlyOnceWith("typed", "folks");
    rerender(page(true, onKeyword, onSave));
    expect(field().readOnly).toBe(true);
    fireEvent.blur(field());
    expect(onKeyword).not.toHaveBeenCalled();
    expect(field().value).toBe("folks");
  });

  it("keeps a refused keyword in its field, and says so", async () => {
    const onKeyword = vi.fn().mockRejectedValueOnce(new Error("refused"));
    render(page(false, onKeyword));
    fireEvent.click(screen.getByText("parent"));
    fireEvent.change(field(), { target: { value: "folks" } });
    fireEvent.blur(field());
    expect(field().readOnly).toBe(true);
    await screen.findByText(/did not save/);
    expect(field().value).toBe("folks");
    fireEvent.blur(field());
    expect(screen.queryByText(/did not save/)).toBeNull();
    await screen.findByText("parent");
  });
});

describe("moving on with a keyword still in its field", () => {
  const field = () => screen.getByLabelText<HTMLInputElement>("keyword");
  function open(onKeyword: (keyword: string) => Promise<void>, typed = "folks") {
    const [onKeep, onSave] = [vi.fn(), vi.fn()];
    const page = (generation: GenerationState) => (
      <MeetFrame
        frame={frame}
        primitives={[]}
        keyword={null}
        story="a [tree] stands"
        generation={generation}
        canGenerate
        onGenerate={() => {}}
        onSave={onSave}
        onKeyword={onKeyword}
        onKeep={onKeep}
        onSkip={() => {}}
      />
    );
    const { rerender } = render(page(nothing));
    fireEvent.click(screen.getByText("parent"));
    fireEvent.change(field(), { target: { value: typed } });
    return { onKeep, onSave, generated: (g: GenerationState) => rerender(page(g)) };
  }
  /** A keyword that waits, as it does while a backup is restored. */
  function waiting() {
    let stored!: () => void;
    const onKeyword = vi.fn(() => new Promise<void>((resolve) => (stored = resolve)));
    return { onKeyword, store: () => act(async () => stored()) };
  }

  it("stores it first, and moves on once", async () => {
    const { onKeyword, store } = waiting();
    const { onKeep } = open(onKeyword);
    // In a browser the click ends the editing first, on a phone it does not.
    fireEvent.blur(field());
    fireEvent.click(screen.getByText("Saving..."));
    fireEvent.click(screen.getByText("Saving..."));
    expect(onKeep).not.toHaveBeenCalled();
    await store();
    expect(onKeep).toHaveBeenCalledOnce();
    expect(onKeyword).toHaveBeenCalledExactlyOnceWith("folks");
  });

  it("stays while it is refused", async () => {
    const { onKeep } = open(vi.fn().mockRejectedValueOnce(new Error("refused")));
    fireEvent.click(screen.getByText("Next kanji"));
    await screen.findByText(/did not save/);
    expect(onKeep).not.toHaveBeenCalled();
    expect(field().value).toBe("folks");
    await act(async () => void fireEvent.click(screen.getByText("Next kanji")));
    expect(onKeep).toHaveBeenCalledOnce();
  });

  it("stays when the learner opens the editor before it is stored", async () => {
    const { onKeyword, store } = waiting();
    const { onKeep, onSave } = open(onKeyword);
    fireEvent.click(screen.getByText("Next kanji"));
    fireEvent.click(screen.getByText("Edit it"));
    // Saving moves on by itself, so a second move would skip a frame.
    fireEvent.click(screen.getByText("Save"));
    await store();
    expect(onSave).toHaveBeenCalledOnce();
    expect(onKeep).not.toHaveBeenCalled();
    expect(editor()).toContain("a [tree] stands");
  });

  it("stays when a story is asked for, or arrives, before it is stored", async () => {
    const story = { literal: "親", story: "the needle", attempt: 1, loading: false, message: null };
    const asked = waiting();
    const first = open(asked.onKeyword);
    fireEvent.click(screen.getByText("Next kanji"));
    fireEvent.click(screen.getByText("Generate"));
    await asked.store();
    expect(first.onKeep).not.toHaveBeenCalled();
    cleanup();

    const arrived = waiting();
    const second = open(arrived.onKeyword);
    fireEvent.click(screen.getByText("Next kanji"));
    second.generated(story);
    await arrived.store();
    expect(second.onKeep).not.toHaveBeenCalled();
    expect(editor()).toContain("the needle");
  });

  it("moves on once when the learner closes the editor and asks again", async () => {
    const { onKeyword, store } = waiting();
    const { onKeep } = open(onKeyword);
    fireEvent.click(screen.getByText("Next kanji"));
    fireEvent.click(screen.getByText("Edit it"));
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.click(screen.getByText("Saving..."));
    await store();
    expect(onKeep).toHaveBeenCalledOnce();
  });

  it("writes a refused one again, though the page may show it by now", async () => {
    const onKeyword = vi.fn().mockRejectedValue(new Error("refused"));
    const props = { frame, primitives: [], story: "a [tree] stands", generation: nothing };
    const onKeep = vi.fn();
    const page = (keyword: string | null) => (
      <MeetFrame
        {...props}
        keyword={keyword}
        canGenerate
        onGenerate={() => {}}
        onSave={() => {}}
        onKeyword={onKeyword}
        onKeep={onKeep}
        onSkip={() => {}}
      />
    );
    const { rerender } = render(page(null));
    fireEvent.click(screen.getByText("parent"));
    fireEvent.change(field(), { target: { value: "folks" } });
    fireEvent.click(screen.getByText("Next kanji"));
    // useKanjiMnemonic() shows it before it is stored, and still does if the read after it fails.
    rerender(page("folks"));
    await screen.findByText(/did not save/);
    await act(async () => void fireEvent.click(screen.getByText("Next kanji")));
    expect(onKeyword).toHaveBeenCalledTimes(2);
    expect(onKeep).not.toHaveBeenCalled();
    expect(field().value).toBe("folks");
  });

  it("writes the old one back if the new one was stored and the story was not", async () => {
    const onKeyword = vi.fn(async () => {});
    const page = (keyword: string | null) => (
      <MeetFrame
        frame={frame}
        primitives={[]}
        keyword={keyword}
        story={null}
        generation={{ literal: "親", story: "s", attempt: 1, loading: false, message: null }}
        canGenerate
        onGenerate={() => {}}
        onSave={() => {}}
        onKeyword={onKeyword}
        onKeep={() => {}}
        onSkip={() => {}}
      />
    );
    const { rerender } = render(page(null));
    fireEvent.click(screen.getByText("parent"));
    fireEvent.change(field(), { target: { value: "folks" } });
    fireEvent.click(screen.getByText("Save"));
    // The field stays open, as the page did not move on.
    rerender(page("folks"));
    fireEvent.change(field(), { target: { value: "parent" } });
    await act(async () => void fireEvent.blur(field()));
    expect(onKeyword).toHaveBeenCalledExactlyOnceWith("parent");
  });

  it("writes nothing for a keyword that was not changed", () => {
    const onKeyword = vi.fn().mockRejectedValue(new Error("refused"));
    const { onKeep } = open(onKeyword, "parent ");
    fireEvent.click(screen.getByText("Next kanji"));
    expect(onKeep).toHaveBeenCalledOnce();
    expect(onKeyword).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("keyword")).toBeNull();
  });
});
