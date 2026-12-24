interface FieldLabelProps {
  htmlFor: string;
  name: string;
  required?: boolean;
}

/** A form field's visible label above its control; the required mark is hidden from screen readers. */
export function FieldLabel({ htmlFor, name, required }: FieldLabelProps) {
  return (
    <label htmlFor={htmlFor} className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
      {name}
      {required && <span aria-hidden="true" className="text-destructive"> *</span>}
    </label>
  );
}
