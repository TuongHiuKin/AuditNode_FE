import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Button } from "@/shared/ui/Button";

/**
 * Two properties of the shared Button that only show as classes here (the browsers measure the
 * box in the mocked Playwright project):
 * - a disabled button keeps the outer width it had enabled, so it draws its outline without
 *   taking space (`ring`, not `border`);
 * - it animates colours only. `transition-all` faded the opacity on the way from disabled to
 *   enabled, and an accessibility scan during those frames measured 4.34:1 on the Save button.
 */
const classListOf = (element: HTMLElement) => element.className.split(/\s+/).filter(Boolean);

describe("shared Button", () => {
  it("animates colours only, never opacity or size", () => {
    render(<Button>Save</Button>);

    const classes = classListOf(screen.getByRole("button", { name: "Save" }));
    expect(classes).toContain("transition-colors");
    expect(classes).not.toContain("transition-all");
    expect(classes).not.toContain("disabled:opacity-70");
  });

  it("draws the disabled outline without taking space", () => {
    render(<Button>Save</Button>);

    const classes = classListOf(screen.getByRole("button", { name: "Save" }));
    expect(classes).toContain("disabled:ring-1");
    expect(classes).toContain("disabled:ring-inset");
    expect(classes).toContain("disabled:ring-border");
    expect(classes).not.toContain("disabled:border");
  });

  it("keeps a disabled ghost button bare: no fill and no outline", () => {
    render(<Button variant="ghost" size="icon" aria-label="Add group"><span aria-hidden>+</span></Button>);

    const classes = classListOf(screen.getByRole("button", { name: "Add group" }));
    expect(classes).toContain("disabled:bg-transparent");
    expect(classes).toContain("disabled:ring-0");
    expect(classes).toContain("disabled:text-muted-foreground");
  });
});
