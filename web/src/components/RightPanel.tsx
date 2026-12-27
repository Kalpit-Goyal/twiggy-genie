import {
  AlertTriangle,
  Bike,
  Check,
  ChevronLeft,
  Clock,
  Loader2,
  MapPin,
  Minus,
  PackageCheck,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShoppingBag,
  Users,
  Trash2,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api';
import {
  allergenLabel,
  formatINR,
  formatTime,
  ORDER_STEPS,
  spiceWord,
  timeAgo,
  type Cart,
  type Order,
} from '../types';

export type PanelTab = 'cart' | 'orders';

interface RightPanelProps {
  cart: Cart | null;
  orders: Order[];
  activeOrder: Order | null;
  activeOrderId: string | null;
  tab: PanelTab;
  open: boolean;
  onTabChange: (tab: PanelTab) => void;
  onClose: () => void;
  onSelectOrder: (orderId: string) => void;
  onBackToOrders: () => void;
  onUpdateQuantity: (dishId: string, quantity: number) => Promise<void>;
  onRemoveItem: (dishId: string) => Promise<void>;
  onClearCart: () => Promise<void>;
  onShareGroup?: () => Promise<void>;
  onCancelOrder: (orderId: string) => Promise<void>;
  onSendMessage: (text: string) => void | Promise<void>;
  onError: (message: string) => void;
  onRefreshOrders: () => void | Promise<void>;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

function vegClass(vegType: string): string {
  if (vegType === 'veg') return 'veg';
  if (vegType === 'egg') return 'egg';
  return 'nonveg';
}

function statusLabel(status: string): string {
  switch (status) {
    case 'PLACED':
      return 'Placed';
    case 'ACCEPTED':
      return 'Accepted';
    case 'PREPARING':
      return 'Preparing';
    case 'OUT_FOR_DELIVERY':
      return 'Out for delivery';
    case 'DELIVERED':
      return 'Delivered';
    case 'CANCELLED':
      return 'Cancelled';
    default:
      return status;
  }
}

function CartSection({
  cart,
  onUpdateQuantity,
  onRemoveItem,
  onClearCart,
  onShareGroup,
  onSendMessage,
  onClose,
  onError,
}: {
  cart: Cart | null;
  onUpdateQuantity: RightPanelProps['onUpdateQuantity'];
  onRemoveItem: RightPanelProps['onRemoveItem'];
  onClearCart: RightPanelProps['onClearCart'];
  onShareGroup?: RightPanelProps['onShareGroup'];
  onSendMessage: RightPanelProps['onSendMessage'];
  onClose: () => void;
  onError: RightPanelProps['onError'];
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const run = async (key: string, action: () => Promise<void>, fallback: string) => {
    if (busyKey) return;
    setBusyKey(key);
    try {
      await action();
    } catch (error) {
      onError(errorText(error, fallback));
    } finally {
      setBusyKey(null);
    }
  };

  if (!cart || cart.items.length === 0) {
    return (
      <div className="panel-empty">
        <span className="panel-empty-icon">
          <ShoppingBag size={26} />
        </span>
        <h3>Your cart is feeling light</h3>
        <p>Tell Genie what you&apos;re craving and your cart will fill up here in real time.</p>
        <div className="panel-empty-actions">
          <button
            type="button"
            className="btn btn-soft btn-sm"
            onClick={() => {
              onClose();
              void onSendMessage('A vegetarian dinner without dairy under ₹350');
            }}
          >
            Try “veg dinner under ₹350”
          </button>
          <button
            type="button"
            className="btn btn-soft btn-sm"
            onClick={() => {
              onClose();
              void onSendMessage('Order my usual');
            }}
          >
            <RotateCcw size={14} /> Order my usual
          </button>
        </div>
      </div>
    );
  }

  const restaurant = cart.restaurant;
  const eta = restaurant?.eta_minutes;

  return (
    <div className="cart-body">
      {restaurant && (
        <div className="cart-rest">
          <span className="cart-rest-icon">
            <UtensilsCrossed size={18} />
          </span>
          <div className="cart-rest-text">
            <strong>{restaurant.name}</strong>
            <span>
              {restaurant.cuisine} · ⭐ {restaurant.rating}
              {eta ? ` · ~${eta} min` : ''}
              {typeof restaurant.distance_km === 'number' ? ` · ${restaurant.distance_km} km` : ''}
            </span>
          </div>
          <span className={`open-pill ${cart.restaurant_open ? 'open' : 'closed'}`}>
            {cart.restaurant_open ? 'Open' : 'Closed'}
          </span>
        </div>
      )}

      {cart.has_safety_issues && (
        <div className="cart-warning">
          <AlertTriangle size={15} /> Some items conflict with your profile. Remove them before checkout.
        </div>
      )}

      <ul className="cart-items">
        {cart.items.map((item) => {
          const busy = busyKey !== null;
          const lineBusy = busyKey === `qty-${item.dish_id}` || busyKey === `rm-${item.dish_id}`;
          return (
            <li key={item.dish_id} className={`cart-item ${lineBusy ? 'busy' : ''}`}>
              <div className="cart-item-main">
                <div className="cart-item-title">
                  <span className={`veg-dot ${vegClass(item.veg_type)}`} title={item.veg_type} />
                  <strong>{item.name}</strong>
                  <span className="cart-item-price">{formatINR(item.line_total)}</span>
                </div>
                <div className="cart-item-meta">
                  {spiceWord(item.spice_level)}
                  {item.jain_friendly ? ' · Jain-friendly' : ''}
                  {item.quantity > 1 ? ` · ${formatINR(item.unit_price)} each` : ''}
                </div>
                <div className="cart-item-allergens">
                  {item.allergens.length === 0 ? (
                    <>No listed allergens</>
                  ) : (
                    <>Contains: {item.allergens.map(allergenLabel).join(', ')}</>
                  )}
                </div>
              </div>
              <div className="cart-item-controls">
                <div className="qty-stepper" role="group" aria-label={`Quantity for ${item.name}`}>
                  <button
                    type="button"
                    onClick={() =>
                      run(
                        `qty-${item.dish_id}`,
                        () => onUpdateQuantity(item.dish_id, Math.max(1, item.quantity - 1)),
                        'Could not update quantity.',
                      )
                    }
                    disabled={busy || item.quantity <= 1}
                    aria-label="Decrease quantity"
                  >
                    <Minus size={14} />
                  </button>
                  <span className="qty-value">{lineBusy ? <Loader2 size={13} className="spin" /> : item.quantity}</span>
                  <button
                    type="button"
                    onClick={() =>
                      run(
                        `qty-${item.dish_id}`,
                        () => onUpdateQuantity(item.dish_id, Math.min(50, item.quantity + 1)),
                        'Could not update quantity.',
                      )
                    }
                    disabled={busy || item.quantity >= 50}
                    aria-label="Increase quantity"
                  >
                    <Plus size={14} />
                  </button>
                </div>
                <button
                  type="button"
                  className="cart-item-remove"
                  onClick={() => run(`rm-${item.dish_id}`, () => onRemoveItem(item.dish_id), 'Could not remove item.')}
                  disabled={busy}
                  aria-label={`Remove ${item.name}`}
                  title="Remove"
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="cart-summary">
        <div className="summary-row">
          <span>Subtotal</span>
          <span>{formatINR(cart.subtotal)}</span>
        </div>
        <div className="summary-row">
          <span>Delivery</span>
          <span className="free-tag">Free</span>
        </div>
        <div className="summary-row total">
          <span>Total</span>
          <span>{formatINR(cart.total)}</span>
        </div>
      </div>

      <div className="cart-actions">
        <button
          type="button"
          className="btn btn-primary btn-block"
          onClick={() => {
            onClose();
            void onSendMessage('preview order');
          }}
          disabled={busyKey !== null}
        >
          <Receipt size={16} /> Preview &amp; confirm in chat
        </button>
        <button
          type="button"
          className="btn btn-link-danger"
          onClick={() => run('clear', onClearCart, 'Could not clear the cart.')}
          disabled={busyKey !== null}
        >
          {busyKey === 'clear' ? <Loader2 size={14} className="spin" /> : <Trash2 size={14} />} Clear cart
        </button>
      </div>
      <p className="cart-note">
        <ShieldCheck size={12} /> Nothing is ordered until you confirm the preview. Totals above ₹2,000 need a second
        yes.
      </p>
    </div>
  );
}

function OrderTracker({
  order,
  onBackToOrders,
  onCancelOrder,
  onSendMessage,
  onClose,
  onError,
}: {
  order: Order;
  onBackToOrders: () => void;
  onCancelOrder: RightPanelProps['onCancelOrder'];
  onSendMessage: RightPanelProps['onSendMessage'];
  onClose: () => void;
  onError: RightPanelProps['onError'];
}) {
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    },
    [],
  );

  useEffect(() => {
    setConfirmCancel(false);
  }, [order.status]);

  const cancelled = order.status === 'CANCELLED';
  const terminal = order.status === 'DELIVERED' || cancelled;
  const currentIndex = ORDER_STEPS.findIndex((step) => step.key === order.status);
  const etaLine =
    order.status === 'DELIVERED'
      ? `Delivered at ${formatTime(order.updated_at)}`
      : cancelled
        ? `Cancelled${order.cancel_reason ? ` — ${order.cancel_reason}` : ''}`
        : `Arriving by ${formatTime(order.estimated_delivery_at)} · ~${order.eta_minutes} min ETA`;

  const askCancel = async () => {
    if (cancelling) return;
    if (!confirmCancel) {
      setConfirmCancel(true);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setConfirmCancel(false), 4000);
      return;
    }
    setConfirmCancel(false);
    setCancelling(true);
    try {
      await onCancelOrder(order.order_id);
    } catch (error) {
      onError(errorText(error, 'Could not cancel that order.'));
    } finally {
      setCancelling(false);
    }
  };

  return (
    <div className="tracker">
      <div className="tracker-top">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onBackToOrders}>
          <ChevronLeft size={15} /> All orders
        </button>
        {!terminal && (
          <span className="live-badge">
            <span className="live-dot" /> Live
          </span>
        )}
      </div>

      <div className="tracker-head">
        <code className="order-id">{order.order_id}</code>
        <h3>{order.restaurant.name}</h3>
        <p>
          {order.restaurant.cuisine} · {order.items.reduce((sum, i) => sum + i.quantity, 0)} item
          {order.items.reduce((sum, i) => sum + i.quantity, 0) === 1 ? '' : 's'} · {formatINR(order.total)}
        </p>
      </div>

      {cancelled ? (
        <div className="tracker-cancelled">
          <X size={18} />
          <div>
            <strong>Order cancelled</strong>
            <span>{order.cancel_reason ?? 'This order was cancelled.'}</span>
          </div>
        </div>
      ) : (
        <>
          <div className="tracker-status-line">
            <span className={`status-chip status-${order.status.toLowerCase()}`}>{statusLabel(order.status)}</span>
            <span className="tracker-eta">
              <Clock size={13} /> {etaLine}
            </span>
          </div>
          <ol className="stepper">
            {ORDER_STEPS.map((step, index) => {
              const done = currentIndex >= 0 && index < currentIndex;
              const current = currentIndex === index;
              return (
                <li key={step.key} className={`step ${done ? 'done' : ''} ${current ? 'current' : ''}`}>
                  <span className="step-dot">{done ? <Check size={12} strokeWidth={3} /> : current ? <span /> : null}</span>
                  <span className="step-label">{step.label}</span>
                </li>
              );
            })}
          </ol>
        </>
      )}

      <div className="tracker-section">
        <h4>
          <Receipt size={14} /> Items
        </h4>
        <ul className="tracker-items">
          {order.items.map((item) => (
            <li key={`${item.dish_id}-${item.name}`}>
              <span className={`veg-dot ${vegClass(item.veg_type)}`} />
              <span className="tracker-item-name">
                {item.quantity} × {item.name}
              </span>
              <span>{formatINR(item.line_total)}</span>
            </li>
          ))}
        </ul>
        <div className="tracker-total">
          <span>Total</span>
          <strong>{formatINR(order.total)}</strong>
        </div>
      </div>

      <div className="tracker-section">
        <h4>
          <MapPin size={14} /> Delivering to
        </h4>
        <p className="tracker-address">
          {[order.delivery_address.line, order.delivery_address.area, order.delivery_address.city]
            .filter(Boolean)
            .join(', ')}
          {order.delivery_address.pincode ? ` — ${order.delivery_address.pincode}` : ''}
        </p>
      </div>

      <div className="tracker-section">
        <h4>
          <Bike size={14} /> Timeline
        </h4>
        <ol className="timeline">
          {order.timeline.map((event, index) => (
            <li key={`${event.status}-${index}`} className={event.status === 'CANCELLED' ? 'cancelled' : ''}>
              <span className="timeline-dot" />
              <div className="timeline-body">
                <div className="timeline-head">
                  <strong>{statusLabel(event.status)}</strong>
                  <span>{formatTime(event.created_at)}</span>
                </div>
                <p>{event.message}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>

      <div className="tracker-actions">
        {order.can_cancel && (
          <button
            type="button"
            className={`btn btn-sm ${confirmCancel ? 'btn-danger' : 'btn-danger-soft'}`}
            onClick={askCancel}
            disabled={cancelling}
          >
            {cancelling ? <Loader2 size={14} className="spin" /> : <X size={14} />}
            {confirmCancel ? 'Tap again to cancel' : 'Cancel order'}
          </button>
        )}
        <button
          type="button"
          className="btn btn-soft btn-sm"
          onClick={() => {
            onClose();
            void onSendMessage(`Track order ${order.order_id}`);
          }}
        >
          <RefreshCw size={14} /> Ask Genie
        </button>
        {order.status === 'DELIVERED' && (
          <button
            type="button"
            className="btn btn-soft btn-sm"
            onClick={() => {
              onClose();
              void onSendMessage('Order my usual');
            }}
          >
            <RotateCcw size={14} /> Reorder
          </button>
        )}
      </div>
    </div>
  );
}

function OrdersList({
  orders,
  onSelectOrder,
  onRefreshOrders,
  onClose,
  onSendMessage,
}: {
  orders: Order[];
  onSelectOrder: (orderId: string) => void;
  onRefreshOrders: () => void | Promise<void>;
  onClose: () => void;
  onSendMessage: RightPanelProps['onSendMessage'];
}) {
  const [refreshing, setRefreshing] = useState(false);

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefreshOrders();
    } finally {
      setRefreshing(false);
    }
  };

  if (orders.length === 0) {
    return (
      <div className="panel-empty">
        <span className="panel-empty-icon">
          <PackageCheck size={26} />
        </span>
        <h3>No orders yet</h3>
        <p>Place your first order and watch it move from the kitchen to your door, live.</p>
        <div className="panel-empty-actions">
          <button
            type="button"
            className="btn btn-soft btn-sm"
            onClick={() => {
              onClose();
              void onSendMessage('Order something spicy under ₹300 that arrives in 30 minutes, no peanuts');
            }}
          >
            Find me dinner
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="orders-list">
      <div className="orders-toolbar">
        <span>
          {orders.length} order{orders.length === 1 ? '' : 's'}
        </span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={refresh} disabled={refreshing}>
          <RefreshCw size={14} className={refreshing ? 'spin' : ''} /> Refresh
        </button>
      </div>
      {orders.map((order) => {
        const itemCount = order.items.reduce((sum, i) => sum + i.quantity, 0);
        return (
          <button
            key={order.order_id}
            type="button"
            className={`order-card ${order.can_cancel ? 'active-order' : ''}`}
            onClick={() => onSelectOrder(order.order_id)}
          >
            <div className="order-card-top">
              <code className="order-id">{order.order_id}</code>
              <span className={`status-chip status-${order.status.toLowerCase()}`}>{statusLabel(order.status)}</span>
            </div>
            <strong className="order-card-rest">{order.restaurant.name}</strong>
            <span className="order-card-items">
              {itemCount} item{itemCount === 1 ? '' : 's'} · {order.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}
            </span>
            <div className="order-card-bottom">
              <span>{formatINR(order.total)}</span>
              <span>{timeAgo(order.placed_at)} ago</span>
            </div>
          </button>
        );
      })}
    </div>
  );
}

export function RightPanel({
  cart,
  orders,
  activeOrder,
  activeOrderId,
  tab,
  open,
  onTabChange,
  onClose,
  onSelectOrder,
  onBackToOrders,
  onUpdateQuantity,
  onRemoveItem,
  onClearCart,
  onCancelOrder,
  onSendMessage,
  onError,
  onRefreshOrders,
}: RightPanelProps) {
  const cartCount = cart?.item_count ?? 0;
  return (
    <aside className={`side-panel ${open ? 'open' : ''}`} aria-label="Cart and orders">
      <div className="panel-head">
        <div className="panel-tabs" role="tablist" aria-label="Cart and orders">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'cart'}
            className={`panel-tab ${tab === 'cart' ? 'active' : ''}`}
            onClick={() => onTabChange('cart')}
          >
            <ShoppingBag size={15} /> Cart
            {cartCount > 0 && <span className="tab-badge">{cartCount}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'orders'}
            className={`panel-tab ${tab === 'orders' ? 'active' : ''}`}
            onClick={() => onTabChange('orders')}
          >
            <PackageCheck size={15} /> Orders
            {orders.length > 0 && <span className="tab-badge tab-badge-muted">{orders.length}</span>}
          </button>
        </div>
        <button type="button" className="icon-btn panel-close" onClick={onClose} aria-label="Close panel">
          <X size={18} />
        </button>
      </div>

      <div className="panel-scroll">
        {tab === 'cart' ? (
          cart && cart.items.length > 0 ? (
            <>
              <div className="panel-live-note">
                <span className="dot-live" /> Live cart — synced with every Genie tool call
              </div>
              <CartSection
                cart={cart}
                onUpdateQuantity={onUpdateQuantity}
                onRemoveItem={onRemoveItem}
                onClearCart={onClearCart}
                onSendMessage={onSendMessage}
                onClose={onClose}
                onError={onError}
              />
            </>
          ) : (
            <CartSection
              cart={cart}
              onUpdateQuantity={onUpdateQuantity}
              onRemoveItem={onRemoveItem}
              onClearCart={onClearCart}
              onSendMessage={onSendMessage}
              onClose={onClose}
              onError={onError}
            />
          )
        ) : activeOrder && activeOrderId ? (
          <OrderTracker
            order={activeOrder}
            onBackToOrders={onBackToOrders}
            onCancelOrder={onCancelOrder}
            onSendMessage={onSendMessage}
            onClose={onClose}
            onError={onError}
          />
        ) : (
          <OrdersList
            orders={orders}
            onSelectOrder={onSelectOrder}
            onRefreshOrders={onRefreshOrders}
            onClose={onClose}
            onSendMessage={onSendMessage}
          />
        )}
      </div>
    </aside>
  );
}
