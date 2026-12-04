// Person 3 (Final): priority levels for queue entries.
//
// Each person waiting has a priority level. The number is what gets stored
// (QueueEntry.priority in MySQL). A higher number is served first, and people
// with the same priority are served in the order they joined.

export const PRIORITY_VALUES = { Low: 1, Medium: 2, High: 3 }

export const DEFAULT_PRIORITY = PRIORITY_VALUES.Medium


// Turn a level name into its number, or null if it is not a real level
export function toPriorityValue(level) {
    return typeof level === 'string' && Object.hasOwn(PRIORITY_VALUES, level)
        ? PRIORITY_VALUES[level]
        : null
}


// Turn a stored number back into a level name to show on screen
export function toPriorityLevel(value) {
    if (value >= PRIORITY_VALUES.High) return 'High'
    if (value === PRIORITY_VALUES.Medium) return 'Medium'
    return 'Low'
}
