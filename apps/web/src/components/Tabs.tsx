interface TabsProps<T extends string> {
  tabs: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
}

/** Underlined tabs, as on the stock and sales pages. On a phone they take two rows. */
export function NavTabs<T extends string>({ tabs, value, onChange, className = "mb-4" }: TabsProps<T>) {
  return (
    <div className={`flex flex-wrap border-b border-gray-200 ${className}`}>
      {tabs.map((tab) => (
        <button
          key={tab.value}
          type="button"
          aria-pressed={tab.value === value}
          onClick={() => onChange(tab.value)}
          className={`px-3 sm:px-4 py-2 border-b-2 font-medium text-sm whitespace-nowrap transition-colors ${
            tab.value === value
              ? "border-primary-600 text-primary-600"
              : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300"
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

/** Pills for a choice within a tab, as on the stock and sales pages. On a narrow phone they scroll sideways. */
export function Pills<T extends string>({ tabs, value, onChange }: Omit<TabsProps<T>, "className">) {
  return (
    <div className="w-fit max-w-full overflow-x-auto rounded-lg">
      <div className="flex w-fit bg-gray-100 p-1 rounded-lg">
        {tabs.map((tab) => (
          <button
            key={tab.value}
            type="button"
            aria-pressed={tab.value === value}
            onClick={() => onChange(tab.value)}
            className={`px-4 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap transition-colors ${
              tab.value === value ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-900"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A choice that shapes the form below it, as wide as the form. */
export function Segments<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  /** For screen readers */
  label: string;
  options: ReadonlyArray<{ value: T; label: string; /** Instead of the label on a phone */ short?: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex rounded-lg bg-gray-100 p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`flex-1 whitespace-nowrap rounded-md px-2 py-2 text-sm font-semibold transition-colors sm:px-4 ${
            option.value === value ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-900"
          }`}
        >
          {option.short ? (
            <>
              <span className="sm:hidden">{option.short}</span>
              <span className="hidden sm:inline">{option.label}</span>
            </>
          ) : (
            option.label
          )}
        </button>
      ))}
    </div>
  );
}

/** Boxes to pick one of, in a form: `className` says how many stand in a row */
export function Choices<T extends string>({
  label,
  options,
  value,
  onChange,
  className = "grid-cols-3",
}: {
  /** For screen readers */
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  /** null = nothing picked yet */
  value: T | null;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={`grid gap-2 ${className}`}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`rounded-lg border px-2 py-2 text-sm font-medium transition-colors ${
            option.value === value
              ? "border-primary-500 bg-primary-50 text-primary-700"
              : "border-gray-200 text-gray-600 hover:border-gray-300"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
