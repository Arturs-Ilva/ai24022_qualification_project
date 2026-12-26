import { signIn, signUp } from "./actions";
export default async function Home({ searchParams }: {
    searchParams: Promise<{
        error?: string;
        message?: string;
    }>;
}) {
    const p = await searchParams;
    return <main className="login">
        <div className="brand">Bill<span>Bay</span></div>
        <h1>Rēķinu uzskaite vienuviet</h1>
        <p>Pārvaldi rēķinus un pārbaudi to apmaksu vienuviet.</p>
        {p.error && <p className="notice error">
            {p.error}
        </p>}
        {p.message && <p className="notice">
            {p.message}
        </p>}
        <div className="loginGrid">
            <form action={signIn} className="panel">
                <h2>Pieslēgties</h2>
                <label>E-pasts<input type="email" name="email" required /></label>
                <label>Parole<input type="password" name="password" required /></label>
                <button>Pieslēgties</button>
            </form>
            <form action={signUp} className="panel">
                <h2>Izveidot kontu</h2>
                <label>E-pasts<input type="email" name="email" required /></label>
                <label>Parole (vismaz 8 rakstzīmes)<input type="password" name="password" minLength={8} required /></label>
                <button>Reģistrēties</button>
            </form>
        </div>
    </main>;
}
