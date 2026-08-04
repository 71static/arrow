// What an AI agent writes when it drifts off the system.
export function CTA() {
  return (
    <button
      style={{
        background: "#2b6cff",
        color: "#ffffff",
        padding: 10,
        fontSize: 13,
        borderRadius: 5,
      }}
    >
      Buy now
    </button>
  );
}

// The subtler failures: a near-miss hex the model hallucinated (one digit off
// the real token), Tailwind arbitrary values that bypass the scales, and a
// variant the component never declared.
export function DangerZone() {
  return (
    <div className="p-[13px] gap-[9px] rounded-[7px] text-[15px]">
      <Button variant="danger" tone="#2b6cfe">
        Delete
      </Button>
    </div>
  );
}
