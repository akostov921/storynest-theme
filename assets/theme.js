// =====================================================================
// Storynest — theme entry. Modern ES module, runs once per page.
// Responsibilities:
//   - IntersectionObserver-based reveals
//   - Mount Web Components (defined inline below)
//   - Wire global cart events (add → drawer open → state refresh)
// =====================================================================

// ---------- 1. Reveal-on-scroll ----------
(function setupReveals() {
  if (!("IntersectionObserver" in window)) return;
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) {
        e.target.classList.add("sn-reveal--shown");
        io.unobserve(e.target);
      }
    }
  }, { rootMargin: "0px 0px -10% 0px", threshold: 0.05 });
  document.querySelectorAll(".sn-reveal").forEach((el) => io.observe(el));
})();

// ---------- 2. Cart state (broadcast on changes) ----------
const cartStore = {
  data: null,
  listeners: new Set(),
  async refresh() {
    try {
      const res = await fetch("/cart.js", { headers: { Accept: "application/json" } });
      this.data = await res.json();
      this.listeners.forEach((fn) => fn(this.data));
    } catch (e) {
      console.warn("[storynest] cart refresh failed", e);
    }
    return this.data;
  },
  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
};
window.Storynest = Object.freeze({ cart: cartStore });
cartStore.refresh();

// ---------- 3. Cart Drawer Web Component ----------
class SnCartDrawer extends HTMLElement {
  connectedCallback() {
    this.innerHTML = `
      <div class="sn-cart-drawer__scrim" data-close></div>
      <aside class="sn-cart-drawer__panel" role="dialog" aria-label="Cart">
        <header class="sn-cart-drawer__head">
          <h2 class="sn-h3">Your nest</h2>
          <button class="sn-cart-drawer__close" data-close aria-label="Close cart">×</button>
        </header>
        <ul class="sn-cart-drawer__items"></ul>
        <footer class="sn-cart-drawer__foot">
          <div class="sn-cart-drawer__subtotal">
            <span>Subtotal</span>
            <strong data-subtotal>—</strong>
          </div>
          <a href="/checkout" class="sn-btn sn-btn--primary sn-cart-drawer__checkout">Checkout</a>
        </footer>
      </aside>
    `;
    this.querySelectorAll("[data-close]").forEach((el) =>
      el.addEventListener("click", () => this.close()));
    this.unsubscribe = cartStore.subscribe((c) => this.render(c));
    if (cartStore.data) this.render(cartStore.data);

    document.addEventListener("storynest:open-cart", () => this.open());
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.classList.contains("is-open")) this.close();
    });
  }
  disconnectedCallback() { this.unsubscribe?.(); }
  open()  { this.classList.add("is-open");  document.body.style.overflow = "hidden"; }
  close() { this.classList.remove("is-open"); document.body.style.overflow = ""; }

  render(cart) {
    if (!cart) return;
    const list = this.querySelector(".sn-cart-drawer__items");
    if (cart.item_count === 0) {
      list.innerHTML = `<li class="sn-cart-drawer__empty">No stories yet — start with <a href="/collections/all">all books</a>.</li>`;
    } else {
      list.innerHTML = cart.items.map((i) => `
        <li class="sn-cart-drawer__item" data-key="${i.key}">
          <img src="${i.image}" alt="${i.title}" width="72" height="96">
          <div class="sn-cart-drawer__meta">
            <a href="${i.url}">${i.product_title}</a>
            <small>${i.variant_title || ""}</small>
            <div class="sn-cart-drawer__qty">
              <button data-q="-" aria-label="Decrease">−</button>
              <span>${i.quantity}</span>
              <button data-q="+" aria-label="Increase">+</button>
              <button data-q="0" class="sn-cart-drawer__remove" aria-label="Remove">remove</button>
            </div>
          </div>
          <strong>${(i.line_price / 100).toFixed(2)} ${cart.currency}</strong>
        </li>
      `).join("");
    }
    this.querySelector("[data-subtotal]").textContent =
      `${(cart.total_price / 100).toFixed(2)} ${cart.currency}`;

    list.querySelectorAll(".sn-cart-drawer__item").forEach((row) => {
      const key = row.dataset.key;
      row.querySelectorAll("button[data-q]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const current = cart.items.find((x) => x.key === key)?.quantity || 0;
          const op = btn.dataset.q;
          const qty = op === "0" ? 0 : op === "+" ? current + 1 : current - 1;
          await fetch("/cart/change.js", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: key, quantity: qty }),
          });
          await cartStore.refresh();
        });
      });
    });
  }
}
customElements.define("sn-cart-drawer", SnCartDrawer);

// ---------- 4. Product Form (Add to Cart) ----------
class SnProductForm extends HTMLElement {
  connectedCallback() {
    const form = this.querySelector("form[action$='/cart/add']");
    if (!form) return;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const btn = form.querySelector("[type=submit]");
      btn?.setAttribute("disabled", "");
      try {
        const res = await fetch("/cart/add.js", {
          method: "POST",
          body: fd,
          headers: { Accept: "application/json" },
        });
        if (!res.ok) throw await res.json();
        await cartStore.refresh();
        document.dispatchEvent(new CustomEvent("storynest:open-cart"));
      } catch (err) {
        console.warn("[storynest] add-to-cart failed", err);
        alert(err?.description || err?.message || "Could not add to cart.");
      } finally {
        btn?.removeAttribute("disabled");
      }
    });
  }
}
customElements.define("sn-product-form", SnProductForm);

// ---------- 5. Variant Picker (radio → submit button state + price) ----------
class SnVariantPicker extends HTMLElement {
  connectedCallback() {
    const product = JSON.parse(this.querySelector("[data-product-json]")?.textContent || "{}");
    if (!product?.variants) return;
    const radios = this.querySelectorAll("input[type=radio][name^=option]");
    const idInput = this.querySelector("input[name=id]");
    const priceEl = this.querySelector("[data-price]");
    const btn = this.closest("form")?.querySelector("[type=submit]");

    const update = () => {
      const selected = {};
      radios.forEach((r) => { if (r.checked) selected[r.name] = r.value; });
      const variant = product.variants.find((v) =>
        Object.entries(selected).every(([_, val], i) => v.options[i] === val)
      );
      if (!variant) return;
      idInput.value = variant.id;
      if (priceEl) priceEl.textContent = (variant.price / 100).toFixed(2);
      if (btn) {
        btn.disabled = !variant.available;
        btn.textContent = variant.available ? "Add to nest" : "Sold out";
      }
    };
    radios.forEach((r) => r.addEventListener("change", update));
    update();
  }
}
customElements.define("sn-variant-picker", SnVariantPicker);

// ---------- 6. Cart-open trigger for header icon ----------
document.addEventListener("click", (e) => {
  const trigger = e.target.closest("[data-cart-toggle]");
  if (trigger) {
    e.preventDefault();
    document.dispatchEvent(new CustomEvent("storynest:open-cart"));
  }
});

// ---------- 7. Header scroll state ----------
(function headerScroll() {
  const header = document.querySelector(".sn-header");
  if (!header) return;
  let scrolled = false;
  const onScroll = () => {
    const now = window.scrollY > 16;
    if (now !== scrolled) {
      scrolled = now;
      header.classList.toggle("is-scrolled", scrolled);
    }
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();
})();

// ---------- 8. Accordion (FAQ) ----------
class SnAccordion extends HTMLElement {
  connectedCallback() {
    this.addEventListener("click", (e) => {
      const head = e.target.closest("[data-accordion-trigger]");
      if (!head) return;
      const item = head.closest("[data-accordion-item]");
      const open = item.hasAttribute("data-open");
      // single-open mode
      this.querySelectorAll("[data-accordion-item][data-open]").forEach((i) => i.removeAttribute("data-open"));
      if (!open) item.setAttribute("data-open", "");
    });
  }
}
customElements.define("sn-accordion", SnAccordion);
