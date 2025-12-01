require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const { query, testConnection } = require('./config/database');

const app = express();
const PORT = process.env.PORT || 3000;

const defaultRoles = [
  { name: 'superAdmin', description: 'Super Administrator - Full system access', precedence: 0 },
  { name: 'admin', description: 'Full system access', precedence: 1 },
  { name: 'manager', description: 'Manage inventory and users', precedence: 10 },
  { name: 'regular', description: 'Standard staff access', precedence: 50 }
];

async function ensureDefaultRoles() {
  try {
    const existingRoles = await query('SELECT name FROM roles');
    const existingNames = new Set(existingRoles.map(role => role.name));
    const missingRoles = defaultRoles.filter(role => !existingNames.has(role.name));

    for (const role of missingRoles) {
      await query(
        'INSERT INTO roles (name, description, precedence) VALUES (?, ?, ?)',
        [role.name, role.description, role.precedence]
      );
    }

    if (missingRoles.length > 0) {
      console.log(`🔧 Created default roles: ${missingRoles.map(r => r.name).join(', ')}`);
    }
  } catch (error) {
    console.error('⚠️ Failed to ensure default roles exist:', error.message);
  }
}

async function getRoleIdByName(roleName) {
  await ensureDefaultRoles();

  const matchingRole = await query('SELECT id FROM roles WHERE name = ?', [roleName]);
  if (matchingRole.length > 0) {
    return matchingRole[0].id;
  }

  const fallback = await query('SELECT id FROM roles ORDER BY precedence LIMIT 1');
  if (fallback.length > 0) {
    return fallback[0].id;
  }

  const error = new Error('roles_not_configured');
  throw error;
}

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Test database connection on startup
testConnection();
ensureDefaultRoles();

// ==================== AUTHENTICATION ENDPOINTS ====================

// Login endpoint
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const normalizedEmail = email.trim().toLowerCase();

    // Find user by email
    const users = await query(
      'SELECT u.*, r.name as role_name FROM users u JOIN roles r ON u.role_id = r.id WHERE u.email = ?',
      [normalizedEmail]
    );

    if (users.length === 0) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const user = users[0];

    // Compare password with bcrypt
    const passwordMatch = await bcrypt.compare(password, user.password_hash);
    if (!passwordMatch) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Update last login
    await query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [user.id]);
    
    // Return user data (without password)
    const { password_hash, ...userData } = user;
    
    res.json({
      success: true,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role_name,
        status: user.status
      }
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Signup endpoint
app.post('/api/auth/signup', async (req, res) => {
  try {
    const { name, email, password } = req.body;
    
    // Validation
    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Name, email, and password are required' });
    }

    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long' });
    }

    const normalizedEmail = email.trim().toLowerCase();

    // Check if email already exists
    const existingUsers = await query('SELECT id FROM users WHERE email = ?', [normalizedEmail]);
    if (existingUsers.length > 0) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    // Generate username from email (take part before @)
    let username = normalizedEmail.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
    
    // Check if username already exists
    const existingUsernames = await query('SELECT id FROM users WHERE username = ?', [username]);
    if (existingUsernames.length > 0) {
      // If username exists, append a number
      let uniqueUsername = username;
      let counter = 1;
      while (true) {
        uniqueUsername = `${username}${counter}`;
        const check = await query('SELECT id FROM users WHERE username = ?', [uniqueUsername]);
        if (check.length === 0) break;
        counter++;
      }
      username = uniqueUsername;
    }

    // Determine role - always create regular customer accounts
    const roleName = 'regular';
    let roleId;
    try {
      roleId = await getRoleIdByName(roleName);
    } catch (error) {
      if (error.message === 'roles_not_configured') {
        return res.status(500).json({ error: 'No roles configured in database. Please set up roles first.' });
      }
      throw error;
    }

    // Hash password
    const saltRounds = 10;
    const password_hash = await bcrypt.hash(password, saltRounds);

    // Insert user
    const userResult = await query(
      `INSERT INTO users (username, email, password_hash, role_id, status) 
       VALUES (?, ?, ?, ?, 'active')`,
      [username, normalizedEmail, password_hash, roleId]
    );

    const userId = userResult.insertId;

    // Insert user profile
    await query(
      `INSERT INTO user_profiles (user_id, full_name, phone, timezone, pref_low_stock, pref_resv) 
       VALUES (?, ?, ?, ?, 1, 1)`,
      [userId, name, null, 'Asia/Seoul']
    );

    // Log activity
    await query(
      `INSERT INTO activity_log (user_id, action, target_type, target_id) 
       VALUES (?, ?, ?, ?)`,
      [userId, 'Account created', 'user', userId.toString()]
    );

    // Get the created user with role info
    const newUsers = await query(
      'SELECT u.*, r.name as role_name FROM users u JOIN roles r ON u.role_id = r.id WHERE u.id = ?',
      [userId]
    );

    const newUser = newUsers[0];
    const { password_hash: _, ...userData } = newUser;

    res.status(201).json({
      success: true,
      message: 'Account created successfully',
      user: userData
    });
  } catch (error) {
    console.error('Signup error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get session/user info
app.get('/api/auth/session', async (req, res) => {
  try {
    const userId = req.headers['x-user-id']; // You'll need to implement proper JWT/auth tokens
    
    if (!userId) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const users = await query(
      'SELECT u.*, r.name as role_name FROM users u JOIN roles r ON u.role_id = r.id WHERE u.id = ?',
      [userId]
    );

    if (users.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const user = users[0];
    const { password_hash, ...userData } = user;
    
    res.json({ user: userData });
  } catch (error) {
    console.error('Session error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ==================== PRODUCTS ENDPOINTS ====================

// Get all products
app.get('/api/products', async (req, res) => {
  try {
    const products = await query(`
      SELECT 
        p.*,
        c.name as category_name,
        (SELECT image_url FROM product_images WHERE product_id = p.id AND is_primary = 1 LIMIT 1) as image_url
      FROM products p
      LEFT JOIN categories c ON p.category_id = c.id
      WHERE p.status = 'active'
      ORDER BY p.created_at DESC
    `);

    res.json(products);
  } catch (error) {
    console.error('Get products error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get single product
app.get('/api/products/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const products = await query(`
      SELECT 
        p.*,
        c.name as category_name,
        (SELECT image_url FROM product_images WHERE product_id = p.id AND is_primary = 1 LIMIT 1) as image_url
      FROM products p
      LEFT JOIN categories c ON p.category_id = c.id
      WHERE p.id = ? AND p.status = 'active'
    `, [id]);

    if (products.length === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }

    res.json(products[0]);
  } catch (error) {
    console.error('Get product error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get single product
app.get('/api/products/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const products = await query(`
      SELECT 
        p.*,
        c.name as category_name,
        (SELECT image_url FROM product_images WHERE product_id = p.id AND is_primary = 1 LIMIT 1) as image_url
      FROM products p
      LEFT JOIN categories c ON p.category_id = c.id
      WHERE p.id = ?
    `, [id]);

    if (products.length === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }

    res.json(products[0]);
  } catch (error) {
    console.error('Get product error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Create product
app.post('/api/products', async (req, res) => {
  try {
    const {
      name, brand, category, size,
      condition, price, originalPrice,
      stock, image
    } = req.body;

    // Validation
    if (!name || !price || stock === undefined) {
      return res.status(400).json({ error: 'Name, price, and stock are required' });
    }

    // Generate SKU if not provided
    const sku = 'SKU-' + Date.now().toString().slice(-8) + '-' + Math.random().toString(36).substr(2, 4).toUpperCase();

    // Get or create category
    let category_id = null;
    if (category) {
      // Check if category exists
      const existingCategories = await query('SELECT id FROM categories WHERE name = ?', [category]);
      if (existingCategories.length > 0) {
        category_id = existingCategories[0].id;
      } else {
        // Create new category
        const categoryResult = await query('INSERT INTO categories (name) VALUES (?)', [category]);
        category_id = categoryResult.insertId;
      }
    }

    // Insert product
    const result = await query(`
      INSERT INTO products (
        sku, name, brand, category_id, size,
        condition_grade, retail_price, original_price,
        stock_quantity, low_stock_threshold, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
    `, [
      sku, name, brand || null, category_id, size || null,
      condition || 'New', price, originalPrice || null,
      stock || 0, 5  // Default low_stock_threshold
    ]);

    const productId = result.insertId;

    // Insert product image if provided
    if (image) {
      await query(`
        INSERT INTO product_images (product_id, image_url, is_primary)
        VALUES (?, ?, 1)
      `, [productId, image]);
    }

    res.json({ success: true, id: productId, sku: sku });
  } catch (error) {
    console.error('Create product error:', error);
    res.status(500).json({ error: 'Internal server error: ' + error.message });
  }
});

// Update product
app.put('/api/products/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const allowedFields = {
      name: req.body.name,
      brand: req.body.brand,
      category_id: req.body.category_id,
      type: req.body.type,
      size: req.body.size,
      condition_grade: req.body.condition_grade,
      retail_price: req.body.retail_price,
      original_price: req.body.original_price,
      stock_quantity: req.body.stock_quantity,
      low_stock_threshold: req.body.low_stock_threshold
    };

    const updates = [];
    const values = [];

    Object.entries(allowedFields).forEach(([key, value]) => {
      if (value !== undefined) {
        updates.push(`${key} = ?`);
        values.push(value);
      }
    });

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields provided to update' });
    }

    values.push(id);

    await query(`
      UPDATE products SET
        ${updates.join(', ')}
      WHERE id = ?
    `, values);

    res.json({ success: true });
  } catch (error) {
    console.error('Update product error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Delete product
app.delete('/api/products/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await query('UPDATE products SET status = "archived" WHERE id = ?', [id]);
    res.json({ success: true });
  } catch (error) {
    console.error('Delete product error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ==================== RESERVATIONS ENDPOINTS ====================

// Get all reservations
app.get('/api/reservations', async (req, res) => {
  try {
    const reservations = await query(`
      SELECT 
        r.*,
        p.name as product_name,
        p.image_url,
        c.first_name, c.last_name, c.email as customer_email,
        u.id as created_by_user_id,
        u.username as created_by_username,
        up.full_name as created_by_name
      FROM reservations r
      JOIN products p ON r.product_id = p.id
      JOIN customers c ON r.customer_id = c.id
      LEFT JOIN users u ON r.created_by = u.id
      LEFT JOIN user_profiles up ON u.id = up.user_id
      ORDER BY r.reserved_at DESC
    `);

    res.json(reservations);
  } catch (error) {
    console.error('Get reservations error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Decrease product stock
app.post('/api/products/:id/decrease-stock', async (req, res) => {
  try {
    const { id } = req.params;
    const { quantity = 1, reason = 'reservation' } = req.body;
    
    // Extract numeric ID if format is 'p123'
    const productId = id.toString().startsWith('p') ? id.toString().substring(1) : id;
    
    // Check current stock
    const products = await query('SELECT stock_quantity FROM products WHERE id = ?', [productId]);
    if (products.length === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }
    
    const currentStock = products[0].stock_quantity;
    if (currentStock < quantity) {
      return res.status(400).json({ error: `Insufficient stock. Available: ${currentStock}, Requested: ${quantity}` });
    }
    
    // Decrease stock
    await query('UPDATE products SET stock_quantity = stock_quantity - ? WHERE id = ?', [quantity, productId]);
    
    // Log inventory movement
    await query(`
      INSERT INTO inventory_movements (product_id, change_qty, reason, reference_type, reference_id)
      VALUES (?, ?, ?, ?, ?)
    `, [productId, -quantity, reason, 'reservation', req.body.reference_id || null]);
    
    // Get updated stock
    const updated = await query('SELECT stock_quantity FROM products WHERE id = ?', [productId]);
    
    res.json({ success: true, newStock: updated[0].stock_quantity });
  } catch (error) {
    console.error('Decrease stock error:', error);
    res.status(500).json({ error: 'Internal server error: ' + error.message });
  }
});

// Create reservation
app.post('/api/reservations', async (req, res) => {
  try {
    const { customer_id, product_id, reserved_price, notes, created_by } = req.body;

    // Generate reservation code
    const reservation_code = 'RES-' + Date.now().toString().slice(-8);

    const result = await query(`
      INSERT INTO reservations (reservation_code, customer_id, product_id, reserved_price, notes, status, created_by)
      VALUES (?, ?, ?, ?, ?, 'Pending', ?)
    `, [reservation_code, customer_id, product_id, reserved_price, notes, created_by || null]);

    // Update inventory
    await query(`
      INSERT INTO inventory_movements (product_id, change_qty, reason, reference_type, reference_id)
      VALUES (?, -1, 'reservation', 'reservation', ?)
    `, [product_id, result.insertId]);

    // Update product stock
    await query('UPDATE products SET stock_quantity = stock_quantity - 1 WHERE id = ?', [product_id]);

    res.json({ success: true, id: result.insertId, reservation_code });
  } catch (error) {
    console.error('Create reservation error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Update reservation status
app.put('/api/reservations/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    await query('UPDATE reservations SET status = ? WHERE id = ?', [status, id]);
    res.json({ success: true });
  } catch (error) {
    console.error('Update reservation error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ==================== CATEGORIES ENDPOINTS ====================

app.get('/api/categories', async (req, res) => {
  try {
    const categories = await query('SELECT * FROM categories ORDER BY name');
    res.json(categories);
  } catch (error) {
    console.error('Get categories error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ==================== CUSTOMERS ENDPOINTS ====================

app.post('/api/customers', async (req, res) => {
  try {
    const { first_name, last_name, email, phone } = req.body;
    
    const result = await query(`
      INSERT INTO customers (first_name, last_name, email, phone)
      VALUES (?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        first_name = VALUES(first_name),
        last_name = VALUES(last_name),
        phone = VALUES(phone)
    `, [first_name, last_name, email, phone]);

    res.json({ success: true, id: result.insertId });
  } catch (error) {
    console.error('Create customer error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ==================== INVENTORY ENDPOINTS ====================

// Create inventory movement
app.post('/api/inventory/movements', async (req, res) => {
  try {
    const { product_id, change_qty, reason, reference_type, reference_id } = req.body;
    
    if (!product_id || change_qty === undefined || !reason) {
      return res.status(400).json({ error: 'product_id, change_qty, and reason are required' });
    }
    
    const result = await query(`
      INSERT INTO inventory_movements (product_id, change_qty, reason, reference_type, reference_id)
      VALUES (?, ?, ?, ?, ?)
    `, [product_id, change_qty, reason, reference_type || null, reference_id || null]);
    
    res.json({ success: true, id: result.insertId });
  } catch (error) {
    console.error('Create inventory movement error:', error);
    res.status(500).json({ error: 'Internal server error: ' + error.message });
  }
});

app.get('/api/inventory/movements', async (req, res) => {
  try {
    const { product_id, category_id } = req.query;
    let sql = `
      SELECT im.*, p.name as product_name, p.category_id, c.name as category_name, u.username as created_by_name
      FROM inventory_movements im
      JOIN products p ON im.product_id = p.id
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN users u ON im.created_by = u.id
    `;
    const params = [];
    const conditions = [];

    if (product_id) {
      conditions.push('im.product_id = ?');
      params.push(product_id);
    }

    if (category_id) {
      conditions.push('p.category_id = ?');
      params.push(category_id);
    }

    if (conditions.length > 0) {
      sql += ' WHERE ' + conditions.join(' AND ');
    }

    sql += ' ORDER BY im.created_at DESC LIMIT 100';

    const movements = await query(sql, params);
    res.json(movements);
  } catch (error) {
    console.error('Get inventory movements error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ==================== HEALTH CHECK ====================

app.get('/api/health', async (req, res) => {
  try {
    await testConnection();
    res.json({ status: 'ok', database: 'connected' });
  } catch (error) {
    res.status(500).json({ status: 'error', database: 'disconnected' });
  }
});

// Start server
app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
  console.log(`📊 API endpoints available at http://localhost:${PORT}/api`);
});



