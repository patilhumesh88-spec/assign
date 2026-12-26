export type ConnectorReversibility = "REVERSIBLE" | "NON_REVERSIBLE";

export class ConnectorUpstreamError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly upstreamStatus: number | null,
    public readonly isTimeout: boolean,
    message: string
  ) {
    super(message);
    this.name = "ConnectorUpstreamError";
  }
}

export interface ConnectorAdapter<TInput, TState> {
  readonly name: string;
  readonly reversibility: ConnectorReversibility;
  fetchBefore(input: TInput): Promise<TState>;
  execute(input: TInput): Promise<TState>;
  fetchAfter(input: TInput, executedState: TState): Promise<TState>;
  compensate(
    input: TInput,
    beforeState: TState,
    afterState: TState
  ): Promise<TState>;
}
