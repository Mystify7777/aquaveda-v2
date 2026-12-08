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

  useEffect(() => {
    const normalized = query.trim();
    if (selected || normalized.length < 2) {
      setResults([]);
      setLoading(false);
      setSearchError(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setSearchError(null);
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
    onChange(user.id);
    setSearchError(null);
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
    } else if (event.key === "Escape") {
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
        aria-expanded={!selected && results.length > 0}
        aria-controls={id + "-options"}
        aria-activedescendant={results[activeIndex] ? id + "-option-" + activeIndex : undefined}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? id + "-error" : undefined}
        placeholder="Search users by name…"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setSelected(null);
          onChange("");
          setCopyStatus(null);
        }}
        onKeyDown={onKeyDown}
        disabled={disabled || Boolean(selected)}
        autoComplete="off"
      />
      {loading && <p role="status" className="text-muted-foreground text-sm">Searching users…</p>}
      {searchError && <p role="alert" className="text-sm">{searchError}</p>}
      {!selected && query.trim().length >= 2 && !loading && !searchError && results.length === 0 && (
        <p className="text-muted-foreground text-sm">No matching users found.</p>
      )}
      {!selected && results.length > 0 && (
        <ul id={id + "-options"} role="listbox" aria-label="Matching users" className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-1">
          {results.map((user, index) => (
            <li key={user.id} className="flex flex-col gap-2 rounded-md px-2 py-2 sm:flex-row sm:items-center">
              <button
                id={id + "-option-" + index}
                type="button"
                role="option"
                aria-selected={activeIndex === index}
                className="min-w-0 flex-1 text-left text-sm"
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(user)}
                disabled={disabled}
              >
                <span className="block truncate font-medium">{user.name}</span>
                <span className="text-muted-foreground text-xs">{user.role} · ID ending {user.id.slice(-6)}</span>
              </button>
              <Button type="button" size="sm" variant="outline" onClick={() => void copyId(user.id)} disabled={disabled}>
                Copy ID
              </Button>
            </li>
          ))}
        </ul>
      )}
      {selected && (
        <div className="rounded-md border bg-muted/30 p-3">
          <p className="text-sm font-medium">Selected grantee</p>
          <p className="text-sm">{selected.name} <span className="text-muted-foreground">({selected.role})</span></p>
          <p className="text-muted-foreground break-all font-mono text-xs">{selected.id}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => void copyId(selected.id)}>Copy user ID</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => {
              setSelected(null);
              setQuery("");
              onChange("");
              setCopyStatus(null);
            }}>
              Change user
            </Button>
          </div>
        </div>
      )}
      {copyStatus && <p role="status" className="text-sm">{copyStatus}</p>}
      {error && <p id={id + "-error"} role="alert" className="text-sm">{error}</p>}
      <input type="hidden" name="granteeId" value={value} />
    </div>
  );
}
