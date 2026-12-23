import { useMemo, useState } from 'react';
import { Plus, Trash2, PackageCheck } from 'lucide-react';
import type { CatalogProduct, StreetOrderItem } from '../types';
import { parsePesos, pesosField, pesosInput } from '../pesos';
import { buildSearchIndex, searchProducts } from './catalogSearch';

interface Props {
  catalog: CatalogProduct[];
  items: StreetOrderItem[];
  onItemsChange: (items: StreetOrderItem[]) => void;
  /**
   * Camioneta de otra persona (cuando el mostrador carga la venta a nombre de un repartidor).
   * Sin esto se usa la camioneta de quien está logueado (vanQuantity del catálogo).
   */
  van?: { label: string; stock: Map<string, number> };
}

const money = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
const fmt = (n: number) => money.format(n);

export default function ProductItemPicker({ catalog, items, onItemsChange, van }: Props) {
  const [productQuery, setProductQuery] = useState('');
  const [unitPrice, setUnitPrice] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [selectedCode, setSelectedCode] = useState<string | undefined>();
  const [error, setError] = useState('');
  // Filtro de la búsqueda: todos los productos o solo los que hay (en el negocio o en la camioneta).
  const [onlyStock, setOnlyStock] = useState(false);

  const catalogByCode = useMemo(() => new Map(catalog.map((p) => [p.code, p])), [catalog]);
  const catalogByLowerCode = useMemo(() => new Map(catalog.map((p) => [p.code.toLowerCase(), p])), [catalog]);
  const vanLabel = van?.label ?? 'tu camioneta';
  const inVan = (code?: string) => (code ? (van ? van.stock.get(code) ?? 0 : catalogByCode.get(code)?.vanQuantity ?? 0) : 0);
  // Cuánto de cada código ya está en la lista (para no prometer de la camioneta más de lo que hay).
  const usedFromList = (code: string, upTo: number) =>
    items.slice(0, upTo).reduce((n, it) => n + (it.code === code ? it.quantity : 0), 0);

  const searchIndex = useMemo(() => buildSearchIndex(catalog), [catalog]);
  const productSuggestions = useMemo(() => {
    if (productQuery.trim().length < 2 || selectedCode) return [];
    const has = (p: CatalogProduct) => p.stock > 0 || inVan(p.code) > 0;
    const found = searchProducts(catalog, searchIndex, productQuery, { limit: 60, keep: onlyStock ? has : undefined });
    // Primero lo que hay para entregar; después lo que no tiene stock.
    return [...found.filter(has), ...found.filter((p) => !has(p))].slice(0, 10);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- inVan depende de van y del catálogo, que ya están
  }, [productQuery, catalog, searchIndex, selectedCode, onlyStock, van]);
  const selectedProduct = selectedCode ? catalogByCode.get(selectedCode) : undefined;

  function pickProduct(p: CatalogProduct) {
    setProductQuery(p.description);
    setUnitPrice(pesosField(p.unitPrice));
    setSelectedCode(p.code);
  }

  function addItem() {
    // Si escribió el código exacto sin elegir de la lista, usamos el producto del catálogo.
    const typedProduct = !selectedCode ? catalogByLowerCode.get(productQuery.trim().toLowerCase()) : undefined;
    const code = selectedCode ?? typedProduct?.code;
    const description = typedProduct ? typedProduct.description : productQuery.trim();
    const price = (unitPrice ? parsePesos(unitPrice) : typedProduct ? Math.round(typedProduct.unitPrice) : NaN);
    const qty = Math.max(1, parseInt(quantity, 10) || 1);
    if (!description) {
      setError('Escribí qué producto es.');
      return;
    }
    if (!Number.isFinite(price) || price <= 0) {
      setError('Ingresá un precio unitario válido.');
      return;
    }
    setError('');
    onItemsChange([
      ...items,
      { code, description, quantity: qty, unitPrice: price, subtotal: Math.round(price * qty * 100) / 100 },
    ]);
    setProductQuery('');
    setUnitPrice('');
    setQuantity('1');
    setSelectedCode(undefined);
  }

  function removeItem(idx: number) {
    onItemsChange(items.filter((_, i) => i !== idx));
  }

  const total = items.reduce((sum, it) => sum + it.subtotal, 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="card">
        <div style={{ fontSize: 13, fontWeight: 700, color: '#fff', marginBottom: 10, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
          Agregar producto
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <label style={{ margin: 0 }}>Producto</label>
          <div style={{ display: 'flex', gap: 4 }} role="group" aria-label="Filtro de stock">
            <button type="button" className={!onlyStock ? 'btn-primary' : 'btn-secondary'} style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => setOnlyStock(false)}>Todos</button>
            <button type="button" className={onlyStock ? 'btn-primary' : 'btn-secondary'} style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => setOnlyStock(true)}>Solo con stock</button>
          </div>
        </div>
        <div style={{ marginTop: 6 }}>
          <input
            className="input-field"
            placeholder="Buscar en el catálogo o escribir manualmente..."
            value={productQuery}
            onChange={(e) => { setProductQuery(e.target.value); setSelectedCode(undefined); }}
          />
          {productQuery.trim().length >= 2 && !selectedCode && (
            <div style={{ color: '#777', fontSize: 11, marginTop: 4 }}>
              Podés escribir parte del nombre, la marca o el código, en cualquier orden y sin tildes.
            </div>
          )}
          {productSuggestions.length > 0 && (
            <div className="card" style={{ padding: 6, marginTop: 6, maxHeight: 260, overflowY: 'auto' }}>
              {productSuggestions.map((p) => (
                <div
                  key={p.code}
                  onClick={() => pickProduct(p)}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 6, cursor: 'pointer' }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = '#2d2d2d')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  <span style={{ color: '#fff', fontSize: 13, flex: 1, minWidth: 0 }}>{p.description}</span>
                  {inVan(p.code) > 0 ? <span className="badge badge-orange" style={{ flexShrink: 0 }}>Camioneta: {inVan(p.code)}</span> : null}
                  {p.stock <= 0 ? (
                    <span className="badge badge-red" style={{ flexShrink: 0 }}>Sin stock</span>
                  ) : (
                    <span className="badge badge-green" style={{ flexShrink: 0 }}>Stock: {p.stock}</span>
                  )}
                  <span style={{ color: '#FE4806', fontWeight: 600, fontSize: 13, flexShrink: 0 }}>
                    {fmt(p.unitPrice)}
                    {p.listPrice && p.listPrice !== p.unitPrice ? <span style={{ display: 'block', color: '#777', fontSize: 11, fontWeight: 400 }}>lista {fmt(p.listPrice)}</span> : null}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 10 }}>
          <div>
            <label>Precio unitario</label>
            <input className="input-field" inputMode="numeric" placeholder="0" value={unitPrice} onChange={(e) => setUnitPrice(pesosInput(e.target.value))} />
          </div>
          <div>
            <label>Cantidad</label>
            <input className="input-field" inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          </div>
        </div>
        {selectedProduct && (
          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', background: '#10241a', border: '1px solid #1f5135', borderRadius: 10, padding: '10px 12px', marginTop: 10 }}>
            <PackageCheck size={18} color="#4ade80" style={{ flexShrink: 0, marginTop: 2 }} />
            <div style={{ minWidth: 0, fontSize: 13 }}>
              <div style={{ color: '#fff', fontWeight: 700 }}>{selectedProduct.description}</div>
              <div style={{ color: '#9ca3af', marginTop: 3, display: 'flex', flexWrap: 'wrap', gap: '2px 14px' }}>
                <span>Código {selectedProduct.code}</span>
                <span>Precio {fmt(selectedProduct.unitPrice)}</span>
                <span style={{ color: selectedProduct.stock > 0 ? '#4ade80' : '#f87171' }}>En el negocio: {selectedProduct.stock}</span>
                {inVan(selectedProduct.code) > 0 && <span style={{ color: '#fb923c' }}>En {vanLabel}: {inVan(selectedProduct.code)}</span>}
              </div>
            </div>
          </div>
        )}
        {selectedCode && inVan(selectedCode) > 0 && (
          <div style={{ color: '#fb923c', fontSize: 12, marginTop: 8 }}>
            Hay {inVan(selectedCode)} en {vanLabel}: se descuentan de ahí, no del negocio.
          </div>
        )}
        {!selectedCode && productQuery.trim().length >= 2 && productSuggestions.length === 0 && !catalogByLowerCode.has(productQuery.trim().toLowerCase()) && (
          <div style={{ color: '#facc15', fontSize: 12, marginTop: 8 }}>
            {onlyStock ? 'No hay productos con stock que coincidan (tocá "Todos" para ver también los que no tienen). ' : 'No se encontró en el catálogo. '}
            Si lo agregás así, queda como producto suelto y no descuenta de ningún lado.
          </div>
        )}
        {selectedCode && catalogByCode.get(selectedCode) && catalogByCode.get(selectedCode)!.stock <= 0 && inVan(selectedCode) <= 0 && (
          <div style={{ color: '#f87171', fontSize: 12, marginTop: 8 }}>
            ⚠ Este producto no tiene stock cargado — se puede agregar igual, pero quedará en negativo.
          </div>
        )}
        {error && <div style={{ color: '#f87171', fontSize: 13, marginTop: 8 }}>{error}</div>}
        <button className="btn-secondary" style={{ marginTop: 10, width: '100%', justifyContent: 'center' }} onClick={addItem}>
          <Plus size={14} /> Agregar
        </button>
      </div>

      {items.length > 0 && (
        <div className="card">
          <div style={{ fontSize: 13, fontWeight: 700, color: '#fff', marginBottom: 10, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            Ítems
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {items.map((it, i) => {
              const product = it.code ? catalogByCode.get(it.code) : undefined;
              const vanHas = it.code ? Math.max(0, inVan(it.code) - usedFromList(it.code, i)) : 0;
              const fromVan = Math.min(vanHas, it.quantity);
              const lowStock = product && product.stock < it.quantity - fromVan;
              return (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#111', padding: '8px 12px', borderRadius: 8 }}>
                  <span style={{ flex: 1, fontSize: 13, color: '#fff', minWidth: 0 }}>
                    {it.quantity} × {it.description}
                    {fromVan > 0 && (
                      <span className="badge badge-orange" style={{ marginLeft: 8 }}>
                        {fromVan === it.quantity ? 'Sale de la camioneta' : `${fromVan} de la camioneta`}
                      </span>
                    )}
                    {lowStock && <span className="badge badge-red" style={{ marginLeft: 8 }}>Sin stock suficiente</span>}
                    {!it.code && !it.components?.length && <span className="badge badge-yellow" style={{ marginLeft: 8 }}>Suelto: no descuenta stock</span>}
                    {it.components && it.components.length > 0 && (
                      <span style={{ display: 'block', fontSize: 12, color: '#888' }}>
                        Incluye: {it.components.map((c) => `${c.quantity * it.quantity} × ${c.description}`).join(' + ')}
                      </span>
                    )}
                  </span>
                  <span style={{ color: '#FE4806', fontWeight: 600, fontSize: 13, flexShrink: 0 }}>{fmt(it.subtotal)}</span>
                  <button style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#f87171', padding: 2, flexShrink: 0 }} onClick={() => removeItem(i)}>
                    <Trash2 size={13} />
                  </button>
                </div>
              );
            })}
          </div>
          <div style={{ textAlign: 'right', marginTop: 10, fontSize: 16, fontWeight: 700, color: '#FE4806' }}>Total: {fmt(total)}</div>
        </div>
      )}
    </div>
  );
}
