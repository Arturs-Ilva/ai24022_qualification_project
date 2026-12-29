type PageResult<T> = {
    data: T[] | null;
    error: { message: string } | null;
    count: number | null;
};

export async function loadAllRows<T>(
    fetchPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
    rowId: (row: T) => string,
): Promise<T[]> {
    const rows: T[] = [];
    const ids = new Set<string>();
    let expectedCount: number | undefined;
    do {
        const { data, error, count } = await fetchPage(rows.length, rows.length + 999);
        if (error || !data || count === null || !Number.isSafeInteger(count) || count < 0)
            throw new Error("Datus neizdevās pilnībā ielādēt.");
        if (expectedCount !== undefined && count !== expectedCount)
            throw new Error("Ielādes laikā dati mainījās. Pārlādē lapu.");
        expectedCount = count;
        if (rows.length + data.length > expectedCount || (!data.length && rows.length < expectedCount))
            throw new Error("Datus neizdevās pilnībā ielādēt.");
        for (const row of data) {
            const id = rowId(row);
            if (!id || ids.has(id))
                throw new Error("Ielādes laikā dati mainījās. Pārlādē lapu.");
            ids.add(id);
            rows.push(row);
        }
    } while (rows.length < expectedCount);
    return rows;
}
