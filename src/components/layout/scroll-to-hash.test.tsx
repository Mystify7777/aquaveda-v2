import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

import { ScrollToHash } from "@/components/layout/scroll-to-hash";

let scrollIntoView: ReturnType<typeof vi.fn>;

beforeEach(() => {
  scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView as unknown as typeof Element.prototype.scrollIntoView;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
});

afterEach(() => {
  window.location.hash = "";
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function mountTarget(id: string) {
  const el = document.createElement("h2");
  el.id = id;
  document.body.appendChild(el);
  return el;
}

describe("ScrollToHash", () => {
  it("scrolls the fragment target into view once after mount", () => {
    const target = mountTarget("discussion-heading");
    window.location.hash = "#discussion-heading";
    render(<ScrollToHash />);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.contexts[0]).toBe(target);
  });

  it("does nothing without a fragment", () => {
    mountTarget("discussion-heading");
    render(<ScrollToHash />);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("does nothing when the fragment names no element", () => {
    window.location.hash = "#missing";
    render(<ScrollToHash />);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("decodes an encoded fragment and tolerates a malformed one", () => {
    mountTarget("a b");
    window.location.hash = "#a%20b";
    const first = render(<ScrollToHash />);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    first.unmount();

    scrollIntoView.mockClear();
    window.location.hash = "#%E0%A4%A"; // invalid escape
    expect(() => render(<ScrollToHash />)).not.toThrow();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("does not re-apply on re-render (it must not fight the reader)", () => {
    mountTarget("discussion-heading");
    window.location.hash = "#discussion-heading";
    const view = render(<ScrollToHash />);
    view.rerender(<ScrollToHash />);
    view.rerender(<ScrollToHash />);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("cancels a pending frame on unmount", () => {
    vi.mocked(window.requestAnimationFrame).mockImplementation(() => 42);
    window.location.hash = "#discussion-heading";
    render(<ScrollToHash />).unmount();
    expect(window.cancelAnimationFrame).toHaveBeenCalledWith(42);
  });

  it("renders nothing", () => {
    const { container } = render(<ScrollToHash />);
    expect(container).toBeEmptyDOMElement();
  });
});
