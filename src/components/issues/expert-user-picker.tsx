"use client";

import { useEffect, useId, useState, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { searchUsersForExpert, type ExpertUserIdentity } from "@/lib/api/identity";

export function ExpertUserPicker({
  value,
  onChange,
  disabled,
  error,
}: {
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  error?: string;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ExpertUserIdentity[]>([]);
  const [selected, setSelected] = useState<ExpertUserIdentity | null>(null);
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const popupOpen = !selected && results.length > 0;

  useEffect(() => {
    const normalized = query.trim();
    if (selected || normalized.length < 2) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void searchUsersForExpert(normalized, { signal: controller.signal })
        .then((page) => {
          setResults(page.items);
          setActiveIndex(0);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setResults([]);
          setSearchError("Couldn't search users. Check your connection and try again.");
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, selected]);

  function choose(user: ExpertUserIdentity) {
    setSelected(user);
    setQuery(user.name);
    setResults([]);
    setLoading(false);
    setSearchError(null);
    onChange(user.id);
    setCopyStatus(null);
  }

  async function copyId(userId: string) {
    try {
      await navigator.clipboard.writeText(userId);
      setCopyStatus("User ID copied.");
    } catch {
      setCopyStatus("Couldn't copy the user ID. Select and copy it manually.");
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" && results.length) {
      event.preventDefault();
      setActiveIndex((current) => (current + 1) % results.length);
    } else if (event.key === "ArrowUp" && results.length) {
      event.preventDefault();
      setActiveIndex((current) => (current - 1 + results.length) % results.length);
    } else if (event.key === "Enter" && results[activeIndex]) {
      event.preventDefault();
      choose(results[activeIndex]);
    } else if (event.key === "Escape" && popupOpen) {
      event.preventDefault();
      setResults([]);
    }
  }

  return (
    <div className="space-y-2">
      <label htmlFor={id + "-search"} className="text-sm font-medium">Find grantee by display name</label>
      <Input
        id={id + "-search"}
        role="combobox"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={popupOpen}
        aria-controls={popupOpen ? id + "-options" : undefined}
        aria-activedescendant={popupOpen && results[activeIndex] ? id + "-option-" + activeIndex : undefined}
        aria-busy={loading}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? id + "-error" : undefined}
        placeholder="Search users by name…"
        value={query}
        onChange={(event) => {
          const nextQuery = event.target.value;
          setQuery(nextQuery);
          setSelected(null);
          setResults([]);
          setLoading(nextQuery.trim().length >= 2);
          setSearchError(null);
          onChange("");
          setCopyStatus(null);
        }}
        onKeyDown={onKeyDown}
        readOnly={Boolean(selected)}
        disabled={disabled}
        autoComplete="off"
      />
      {loading && <p role="status" aria-live="polite" className="text-muted-foreground text-sm">Searching users…</p>}
      {searchError && <p role="alert" className="text-sm">{searchError}</p>}
      {!selected && query.trim().length >= 2 && !loading && !searchError && results.length === 0 && (
        <p role="status" aria-live="polite" className="text-muted-foreground text-sm">No matching users found.</p>
      )}
      {popupOpen && (
        <>
          <p className="sr-only" role="status" aria-live="polite">{results.length} matching users. Use the arrow keys to navigate and Enter to select.</p>
          <ul id={id + "-options"} role="listbox" aria-label="Matching users" className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-1">
            {results.map((user, index) => (
              <li
                key={user.id}
                id={id + "-option-" + index}
                role="option"
                aria-selected={activeIndex === index}
                className="flex cursor-pointer flex-col gap-1 rounded-md px-2 py-2 text-sm hover:bg-muted sm:flex-row sm:items-center sm:justify-between"
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(user)}
              >
                <span className="block truncate font-medium">{user.name}</span>
                <span className="text-muted-foreground text-xs">{user.role} · ID ending {user.id.slice(-6)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {selected && (
        <div className="rounded-md border bg-muted/30 p-3">
          <p className="text-sm font-medium">Selected grantee</p>
          <p className="text-sm">{selected.name} <span className="text-muted-foreground">({selected.role})</span></p>
          <p className="text-muted-foreground break-all font-mono text-xs">{selected.id}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => void copyId(selected.id)} disabled={disabled}>Copy user ID</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => {
              setSelected(null);
              setQuery("");
              setResults([]);
              setLoading(false);
              setSearchError(null);
              onChange("");
              setCopyStatus(null);
            }} disabled={disabled}>
              Change user
            </Button>
          </div>
        </div>
      )}
      {copyStatus && <p role="status" aria-live="polite" className="text-sm">{copyStatus}</p>}
      {error && <p id={id + "-error"} role="alert" className="text-sm">{error}</p>}
      <input type="hidden" name="granteeId" value={value} />
    </div>
  );
}
