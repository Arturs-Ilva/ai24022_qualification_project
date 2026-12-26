import "./style.css";
export const metadata = { title: "BillBay | Rēķinu uzskaite", description: "Vienkārša rēķinu uzskaites sistēma" };
export default function Layout({ children }: {
    children: React.ReactNode;
}) {
    return <html lang="lv">
        <body>
            {children}
        </body>
    </html>;
}
