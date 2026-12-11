declare module '@agents/*.mjs' {
  const decide: (
    view: import('@ricochet/shared').ObservationV2,
    memory: Record<string, unknown>,
    random: () => number,
  ) => import('@ricochet/shared').ActionInput;
  export default decide;
}
