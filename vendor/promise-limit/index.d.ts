declare function limitFactory<T>(concurrency?: number): limitFactory.Limit<T>
declare namespace limitFactory {
  type Limit<T> = ((fn: () => Promise<T>) => Promise<T>) & {
    map<U>(items: ReadonlyArray<T>, mapper: (value: T) => Promise<U>): Promise<U[]>
    readonly queue: number
  }
}
export = limitFactory
