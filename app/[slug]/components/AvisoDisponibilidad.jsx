export default function AvisoDisponibilidad({ cantidad, conReserva = false }) {
  const unidades = Number(cantidad);
  if (unidades !== 1 && unidades !== 2) return null;

  return (
    <div style={{
      marginTop: 8, padding: "8px 10px", borderRadius: 8,
      background: "#fff8e8", color: "#754b0b", textAlign: "left",
      border: "1px solid #f2dfb6", fontSize: 11, lineHeight: 1.4,
    }}>
      <strong style={{ display: "block", fontSize: 12, marginBottom: 3 }}>
        Pocas unidades disponibles
      </strong>
      <span>
        {conReserva ? "Al agregarlo al carrito, tus unidades quedan reservadas durante 6 horas."
          : "Confirma tu pedido antes de que se agote."}
      </span>
    </div>
  );
}
